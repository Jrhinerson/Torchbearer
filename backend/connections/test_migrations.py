import uuid

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from .connection import GitHubService, ReconnectRequired
from .models import GitHubConnection


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("source", "uuid_field"),
    [
        ("0001_initial", "config_id"),
        ("0002_githubconnection_client_id", "config_id"),
        ("0003_rename_config_id_credential_id", "credential_id"),
    ],
)
def test_upgrade_preserves_identity_and_requires_explicit_cli_link(settings, source, uuid_field):
    settings.TORCHBEARER_GITHUB_CLI_ENABLED = True
    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    old = [("connections", source)]
    generation = uuid.uuid4()
    try:
        executor.migrate(old)
        model = executor.loader.project_state(old).apps.get_model("connections", "GitHubConnection")
        values = {uuid_field: generation, "account_id": 42, "login": "retained", "name": "Old User"}
        if source != "0001_initial":
            values["client_id"] = "old-public-id"
        saved = model.objects.create(**values)
        MigrationExecutor(connection).migrate(latest)
        upgraded = GitHubConnection.objects.get()
        assert upgraded.connection_id == generation
        assert upgraded.cli_login == ""
        assert upgraded.connected_at == saved.connected_at
        service = GitHubService()
        assert service.status()["account"]["login"] == "retained"
        assert service.status()["account"]["reauthorization_required"]
        with pytest.raises(ReconnectRequired):
            service.read(lambda *_: pytest.fail("Legacy connection was used"))
    finally:
        MigrationExecutor(connection).migrate(latest)
