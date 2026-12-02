from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("connections", "0004_cli_account")]
    operations = [migrations.RemoveField(model_name="githubconnection", name="client_id")]
