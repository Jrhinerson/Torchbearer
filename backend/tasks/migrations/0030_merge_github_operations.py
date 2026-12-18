from importlib import import_module

from django.db import migrations

pending = import_module("tasks.migrations.0029_board_pending_requests")
changes = import_module("tasks.migrations.0026_operations_changes")


def update_positions(where):
    return pending.update_positions(f"({where}) AND task.archived_at IS NULL").replace(
        "WHEN task.completed_at IS NOT NULL THEN 'done'",
        """WHEN task.completed_at IS NOT NULL THEN
                CASE WHEN EXISTS (
                    SELECT 1 FROM tasks_githubpullrequest AS pull
                    WHERE pull.task_id = task.id AND pull.failed AND pull.version <> pull.reviewed
                ) THEN 'needs_you' ELSE 'done' END""",
    )


def pull_position(event, row, fields=()):
    return pending.positions.maintain_position(
        "tasks_githubpullrequest",
        event,
        update_positions(f"task.id = {row}.task_id"),
        fields=fields,
    )


table = "tasks_githubpullrequest"
pull_fields = ("failed", "version", "reviewed")
current = [
    *pending.position_triggers(
        update_positions,
        pending=True,
        task_update=(
            "DELETE FROM tasks_boardposition WHERE task_id = NEW.id AND NEW.archived_at IS NOT NULL;"
            + update_positions("task.id = NEW.id")
        ),
        fields=(*pending.task_fields, "archived_at"),
    ),
    pending.request_trigger("INSERT", "NEW", update=update_positions),
    pending.request_trigger("UPDATE", "NEW", ("answer", "expired"), update=update_positions),
    pending.request_trigger("DELETE", "OLD", update=update_positions),
    pull_position("INSERT", "NEW"),
    pull_position("UPDATE", "NEW", pull_fields),
    pull_position("DELETE", "OLD"),
    changes.journal_trigger(table, "INSERT", "NEW.task_id"),
    changes.journal_trigger(table, "DELETE", "OLD.task_id"),
    changes.journal_trigger(
        table,
        "UPDATE",
        "NEW.task_id",
        (*pull_fields, "repository", "number", "completed_from_merge"),
    ),
    migrations.RunSQL(
        """CREATE TRIGGER operation_github_issue_update
        AFTER UPDATE OF github_issue_version, github_issue_reviewed, archived_at ON tasks_task
        WHEN OLD.github_issue_version IS NOT NEW.github_issue_version
          OR OLD.github_issue_reviewed IS NOT NEW.github_issue_reviewed
          OR OLD.archived_at IS NOT NEW.archived_at
        BEGIN
            INSERT INTO tasks_operationschange (task_id, deleted) VALUES (NEW.id, 0);
        END""",
        "DROP TRIGGER operation_github_issue_update",
    ),
]


class Migration(migrations.Migration):
    dependencies = [
        ("tasks", "0029_board_pending_requests"),
        ("tasks", "0029_github_linked_checks"),
    ]

    operations = [
        migrations.RunSQL(
            [
                *(trigger.reverse_sql for trigger in pending.current),
                *(trigger.sql for trigger in current),
                """DELETE FROM tasks_boardposition WHERE task_id IN (
                    SELECT id FROM tasks_task WHERE archived_at IS NOT NULL
                )""",
                update_positions("1"),
            ],
            [
                *(trigger.reverse_sql for trigger in current),
                *(trigger.sql for trigger in pending.current),
                pending.update_positions("1"),
            ],
        )
    ]
