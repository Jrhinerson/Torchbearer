from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("connections", "0003_rename_config_id_credential_id")]

    operations = [
        migrations.RenameField(
            model_name="githubconnection", old_name="credential_id", new_name="connection_id"
        ),
        migrations.AddField(
            model_name="githubconnection",
            name="cli_login",
            field=models.CharField(blank=True, default="", max_length=39),
            preserve_default=False,
        ),
    ]
