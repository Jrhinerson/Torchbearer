import os
from pathlib import Path

from django.db import migrations, models


def populate_keys(apps, schema_editor):
    project = apps.get_model("projects", "Project")
    rows = project.objects.using(schema_editor.connection.alias)
    seen = {}
    for row in rows.iterator():
        folder = Path(row.path)
        try:
            folder = folder.resolve()
        except OSError, RuntimeError, ValueError:
            pass
        key = os.path.normcase(os.path.normpath(str(folder)))
        if key in seen:
            raise RuntimeError(f"Projects share one folder: {seen[key]!r} and {row.path!r}.")
        seen[key] = row.path
        rows.filter(pk=row.pk).update(path_key=key)


class Migration(migrations.Migration):
    dependencies = [
        ("projects", "0001_initial"),
        ("tasks", "0006_merge_projects_and_workflow"),
    ]
    operations = [
        migrations.RenameField("project", "archived", "removed"),
        migrations.AddField("project", "archived_at", models.DateTimeField(null=True, blank=True)),
        migrations.AddField("project", "pinned_at", models.DateTimeField(null=True, blank=True)),
        migrations.AddField("project", "revision", models.PositiveIntegerField(default=0)),
        migrations.AddField("project", "path_key", models.CharField(max_length=4096, null=True)),
        migrations.RunPython(populate_keys, migrations.RunPython.noop),
        migrations.AlterField(
            "project", "path_key", models.CharField(max_length=4096, unique=True, editable=False)
        ),
    ]
