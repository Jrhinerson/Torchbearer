"""Run the official Claude Agent SDK inside Torchbearer's owned process tree."""

import asyncio
import json
import os
import sys
import threading
from dataclasses import asdict
from pathlib import Path

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)


def send(event_type, **values):
    print(json.dumps({"type": event_type, **values}, ensure_ascii=False), flush=True)


def question_fields(questions):
    return [
        {
            "id": str(index),
            "label": question["question"],
            "free_text": True,
            "options": [
                {"id": option["label"], "label": option["label"]}
                for option in question.get("options") or []
                if isinstance(option.get("label"), str)
            ],
        }
        for index, question in enumerate(questions)
        if not question.get("multiSelect") and isinstance(question.get("question"), str)
    ]


def blocks(content):
    for block in content:
        if isinstance(block, TextBlock):
            yield {"type": "text", "text": block.text}
        elif isinstance(block, ToolUseBlock):
            yield {"type": "tool_use", "id": block.id, "name": block.name, "input": block.input}
        elif isinstance(block, ToolResultBlock):
            yield {
                "type": "tool_result",
                "tool_use_id": block.tool_use_id,
                "is_error": block.is_error,
            }


async def run_turn(request):
    loop = asyncio.get_running_loop()
    pending = {}
    sequence = 0
    reader_closed = threading.Event()

    def respond(frame):
        future = pending.get(frame.get("id"))
        if future is not None and not future.done():
            future.set_result(frame.get("answers") or {})

    def read():
        data = b""
        try:
            while not reader_closed.is_set() and (chunk := os.read(sys.stdin.fileno(), 8192)):
                data += chunk
                if len(data) > 2 * 1024 * 1024:
                    return
                while b"\n" in data:
                    line, data = data.split(b"\n", 1)
                    frame = json.loads(line)
                    if isinstance(frame, dict) and frame.get("type") == "response":
                        loop.call_soon_threadsafe(respond, frame)
        except ValueError, OSError, RuntimeError:
            pass

    async def can_use_tool(tool, input_data, context):
        nonlocal sequence
        if tool not in request["options"]["tools"]:
            return PermissionResultDeny(message="This tool is unavailable in this workflow stage.")
        if tool in {"Edit", "Write"}:
            workspace = Path(request["options"]["cwd"]).resolve()
            path = Path(input_data.get("file_path") or "")
            if not (workspace / path).resolve().is_relative_to(workspace):
                return PermissionResultDeny(message="File changes must stay in the task workspace.")
        sequence += 1
        identifier = str(sequence)
        future = loop.create_future()
        pending[identifier] = future
        try:
            if tool == "AskUserQuestion":
                questions = input_data.get("questions") or []
                fields = question_fields(questions)
                if not fields or len(fields) != len(questions):
                    return PermissionResultDeny(message="Ask this question in the conversation.")
                send(
                    "request",
                    id=identifier,
                    kind="question",
                    title="Claude has a question",
                    detail="",
                    fields=fields,
                )
                reply = await future
                if not reply:
                    return PermissionResultDeny(message="The question was declined.")
                answers = {
                    question["question"]: reply[str(index)]
                    for index, question in enumerate(questions)
                }
                return PermissionResultAllow(updated_input={**input_data, "answers": answers})
            send(
                "request",
                id=identifier,
                kind="permission",
                title=f"Approve {tool}?",
                detail=str(input_data.get("command") or input_data.get("file_path") or tool),
                fields=[
                    {
                        "id": "decision",
                        "label": "Permission",
                        "options": [
                            {"id": "accept", "label": "Allow once"},
                            {"id": "decline", "label": "Decline"},
                        ],
                    }
                ],
            )
            reply = await future
            if reply.get("decision") == "accept":
                return PermissionResultAllow()
            return PermissionResultDeny(message="The action was declined.")
        finally:
            pending.pop(identifier, None)

    threading.Thread(target=read, daemon=True).start()
    try:
        options = ClaudeAgentOptions(**request["options"], can_use_tool=can_use_tool)
        async with ClaudeSDKClient(options=options) as client:
            await client.query(request["prompt"])
            async for message in client.receive_response():
                if isinstance(message, StreamEvent):
                    send("delta", event=message.event)
                elif isinstance(message, SystemMessage) and message.subtype == "init":
                    send("session", reference=message.data.get("session_id"))
                elif isinstance(message, AssistantMessage):
                    send(
                        "assistant",
                        message={
                            "model": message.model,
                            "role": "assistant",
                            "content": list(blocks(message.content)),
                        },
                    )
                elif isinstance(message, UserMessage) and isinstance(message.content, list):
                    send("user", message={"content": list(blocks(message.content))})
                elif isinstance(message, ResultMessage):
                    send("result", **asdict(message))
    finally:
        reader_closed.set()


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        asyncio.run(run_turn(json.loads(sys.stdin.readline())))
    except Exception:
        send(
            "error",
            message="The Claude Agent SDK could not complete the turn. Check its connection.",
        )
