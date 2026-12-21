from contextlib import contextmanager

from django.db import migrations


@contextmanager
def preserve_sqlite_triggers(schema_editor, table):
    if schema_editor.connection.vendor != "sqlite":
        yield
        return

    # A SQLite table rebuild drops its own triggers and requires temporarily
    # removing triggers on other tables that reference it.
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(
            "SELECT name, sql FROM sqlite_master WHERE type = 'trigger'"
            " AND (tbl_name = %s OR instr(sql, %s) > 0)",
            [table, table],
        )
        triggers = cursor.fetchall()
    for name, _ in triggers:
        identifier = '"' + name.replace('"', '""') + '"'
        schema_editor.execute(f"DROP TRIGGER {identifier}", params=None)
    yield
    for _, sql in triggers:
        schema_editor.execute(sql, params=None)


class PreserveSQLiteTriggers:
    def database_forwards(self, app_label, schema_editor, from_state, to_state):
        table = from_state.apps.get_model(app_label, self.model_name)._meta.db_table
        with preserve_sqlite_triggers(schema_editor, table):
            super().database_forwards(app_label, schema_editor, from_state, to_state)

    def database_backwards(self, app_label, schema_editor, from_state, to_state):
        table = from_state.apps.get_model(app_label, self.model_name)._meta.db_table
        with preserve_sqlite_triggers(schema_editor, table):
            super().database_backwards(app_label, schema_editor, from_state, to_state)


class AddFieldPreservingTriggers(PreserveSQLiteTriggers, migrations.AddField):
    pass


class AddConstraintPreservingTriggers(PreserveSQLiteTriggers, migrations.AddConstraint):
    pass


class RemoveConstraintPreservingTriggers(PreserveSQLiteTriggers, migrations.RemoveConstraint):
    pass
