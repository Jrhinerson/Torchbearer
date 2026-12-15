"""Map Codex questions and bounded approval decisions to workspace requests."""

from pathlib import Path

APPROVAL_METHODS = {
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
}


def answer_codex_request(channel, live, message):
    method = message["method"]
    params = message.get("params") or {}

    def respond(result):
        channel.send({"jsonrpc": "2.0", "id": message["id"], "result": result})

    if method == "item/tool/requestUserInput":
        questions = params.get("questions") or []
        fields = [
            {
                "id": question["id"],
                "label": str(question.get("question") or question.get("header") or "Question")[
                    :500
                ],
                "options": [
                    {
                        "id": option["label"],
                        "label": option["label"],
                        "description": str(option.get("description") or "")[:500],
                        "recommended": option.get("recommended") is True,
                    }
                    for option in (question.get("options") or [])[:12]
                    if isinstance(option.get("label"), str)
                ],
                "free_text": bool(question.get("isOther") or not question.get("options")),
            }
            for question in questions
            if not question.get("isSecret") and isinstance(question.get("id"), str)
        ]
        if len(fields) == len(questions) and live.ask(
            "question",
            "Codex has a question",
            "",
            fields,
            lambda answers: respond(
                {"answers": {key: {"answers": [value]} for key, value in answers.items()}}
            ),
        ):
            return
        respond({"answers": {}})
    elif method in APPROVAL_METHODS:
        cwd = params.get("cwd")
        choices = params.get("availableDecisions")
        may_ask = (
            live.turn.run.execution_settings.get("effective_sandbox") == "workspace-write"
            and not params.get("grantRoot")
            and not params.get("networkApprovalContext")
            and not params.get("additionalPermissions")
            and (cwd is None or Path(cwd).resolve() == live.turn.workspace.resolve())
            and (not choices or "accept" in choices)
        )
        fields = [
            {
                "id": "decision",
                "label": "Permission",
                "options": [
                    {"id": "accept", "label": "Allow once"},
                    {"id": "decline", "label": "Decline"},
                ],
            }
        ]
        if may_ask and live.ask(
            "permission",
            "Approve this action?",
            str(
                params.get("command") or params.get("reason") or "Apply the proposed file changes."
            ),
            fields,
            lambda answers: respond({"decision": answers["decision"]}),
        ):
            return
        respond({"decision": "decline"})
    else:
        channel.send(
            {
                "jsonrpc": "2.0",
                "id": message["id"],
                "error": {
                    "code": -32601,
                    "message": "This request is unavailable in the current stage.",
                },
            }
        )
