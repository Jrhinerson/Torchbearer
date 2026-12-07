"""Exercise App Server framing without an account or model calls."""

import json
import sys
import time

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")


def send(**message):
    print(json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False), flush=True)


def respond(request, result):
    send(id=request["id"], result=result)


if "--version" in sys.argv:
    print("codex-cli 0.162.1")
    sys.exit()

thread_id = "fixture-thread"
count = 0
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize":
        respond(request, {"userAgent": "fixture"})
    elif method in {"thread/start", "thread/resume"}:
        respond(request, {"thread": {"id": thread_id}})
    elif method == "turn/start":
        count += 1
        turn_id = f"fixture-turn-{count}"
        params = request["params"]
        prompt = json.loads(params["input"][0]["text"])
        ids = {"threadId": thread_id, "turnId": turn_id}
        turn = {"id": turn_id, "status": "inProgress"}
        respond(request, {"turn": turn})
        send(method="turn/started", params={"threadId": thread_id, "turn": turn})
        send(
            method="item/agentMessage/delta",
            params={**ids, "itemId": "message", "delta": "I’m checking the workspace. "},
        )
        time.sleep(0.22)
        result = {
            "outcome": "complete",
            "summary": f"Turn {count} is ready for review",
            "details": prompt.get("feedback") or "Read the repository and confirmed the scope.",
            "tests": [],
        }
        if "workflow_steps" in params["outputSchema"]["properties"]:
            stage = prompt.get("stage", "plan")
            result["workflow_steps"] = [
                {
                    "step_id": step["id"],
                    "outcome": "complete",
                    "summary": "Verified scope against the repository.",
                    "test_indexes": [],
                }
                for step in prompt.get("workflow", {}).get("steps", [])
                if step["stage"] == stage
            ]
            result["artifacts"] = {"decision": None}
        send(
            method="item/completed",
            params={
                **ids,
                "item": {"id": "report", "type": "agentMessage", "text": json.dumps(result)},
            },
        )
        send(
            method="turn/completed",
            params={"threadId": thread_id, "turn": {**turn, "status": "completed"}},
        )
