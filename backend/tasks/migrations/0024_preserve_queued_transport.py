from django.db import migrations


def preserve_queued_transport(apps, schema_editor):
    runs = apps.get_model("tasks", "AgentRun")
    database = schema_editor.connection.alias
    queued = runs.objects.using(database).filter(state="queued", agent__in=["codex", "claude", "pi"])
    for run in queued.iterator(chunk_size=64):
        if "transport" not in run.execution_settings:
            run.execution_settings = {**run.execution_settings, "transport": "legacy"}
            run.save(update_fields=["execution_settings"], using=database)


class Migration(migrations.Migration):
    dependencies = [("tasks", "0023_concurrent_workspaces")]
    operations = [migrations.RunPython(preserve_queued_transport, migrations.RunPython.noop)]
