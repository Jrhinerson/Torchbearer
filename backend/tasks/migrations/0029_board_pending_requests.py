from importlib import import_module

from django.db import migrations

positions = import_module("tasks.migrations.0028_board_position")


def update_positions(where):
    return positions.update_positions(where).replace(
        "WHEN run.state IN",
        """WHEN run.state = 'running' AND NOT run.cancel_requested AND EXISTS (
                SELECT 1 FROM tasks_conversationrequest AS request
                WHERE request.run_id = run.id AND NOT request.expired
                    AND request.answer IS NULL
            ) THEN 'needs_you'
            WHEN run.state IN""",
    )


task_fields = ("project_id", "completed_at", "status", "routing_mode", "created_at")


def position_triggers(update, *, pending, task_update=None, fields=task_fields):
    return [
        positions.maintain_position("tasks_task", "INSERT", update("task.id = NEW.id")),
        positions.maintain_position(
            "tasks_task", "UPDATE", task_update or update("task.id = NEW.id"), fields=fields
        ),
        positions.maintain_position("tasks_agentrun", "INSERT", update("task.id = NEW.task_id")),
        positions.maintain_position("tasks_agentrun", "DELETE", update("task.id = OLD.task_id")),
        positions.maintain_position(
            "tasks_agentrun",
            "UPDATE",
            update("task.id IN (OLD.task_id, NEW.task_id)"),
            fields=("task_id", "sequence", "state", *(("cancel_requested",) if pending else ())),
        ),
    ]


def request_trigger(event, row, fields=(), *, update=update_positions):
    task_id = f"(SELECT task_id FROM tasks_agentrun WHERE id = {row}.run_id)"
    return positions.maintain_position(
        "tasks_conversationrequest",
        event,
        update(f"task.id = {task_id}")
        + f"; INSERT INTO tasks_operationschange (task_id, deleted) SELECT {task_id}, 0",
        fields=fields,
    )


previous = position_triggers(positions.update_positions, pending=False)
current = [
    *position_triggers(update_positions, pending=True),
    request_trigger("INSERT", "NEW"),
    request_trigger("UPDATE", "NEW", ("answer", "expired")),
    request_trigger("DELETE", "OLD"),
]


class Migration(migrations.Migration):
    dependencies = [("tasks", "0028_board_position")]

    operations = [
        migrations.RunSQL(
            [
                *(trigger.reverse_sql for trigger in previous),
                *(trigger.sql for trigger in current),
                update_positions("1"),
            ],
            [
                *(trigger.reverse_sql for trigger in current),
                *(trigger.sql for trigger in previous),
                positions.update_positions("1"),
            ],
        )
    ]
