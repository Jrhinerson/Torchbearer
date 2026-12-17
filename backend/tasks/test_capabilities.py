import json

from .capabilities import capabilities


def test_codex_catalog_is_model_specific(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "models_cache.json").write_text(
        json.dumps(
            {
                "models": [
                    {
                        "slug": "example",
                        "visibility": "list",
                        "display_name": "Example",
                        "supported_reasoning_levels": [{"effort": "high"}, {"effort": "ultra"}],
                        "service_tiers": [{"id": "priority"}],
                    },
                    {"slug": "hidden", "visibility": "hide"},
                ]
            }
        )
    )
    models = capabilities("codex")["models"]
    assert [entry["id"] for entry in models] == ["", "example"]
    assert models[1]["thinking_levels"] == ["high", "ultra"]
    assert models[1]["speeds"] == ["default", "standard", "fast"]


def test_missing_or_malformed_catalog_has_default(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    assert capabilities("codex")["models"][0]["id"] == ""
    (tmp_path / "models_cache.json").write_text('{"models": null}')
    assert len(capabilities("codex")["models"]) == 1


def test_missing_cli_has_no_invented_models():
    for agent in ("claude", "pi"):
        result = capabilities(agent)
        assert len(result["models"]) == 1
        assert result["models"][0]["speeds"] == ["default"]


def test_pi_catalog_maps_configured_models_and_thinking(monkeypatch):
    monkeypatch.delenv("TORCHBEARER_PI_COMMAND", raising=False)
    monkeypatch.setattr(
        "tasks.capabilities.cli_output",
        lambda *args: (
            "provider model context max-out thinking images\n"
            "ollama small:latest 32K 4K yes no\n"
            "ollama plain:latest 32K 4K no no\n"
        ),
    )
    models = capabilities("pi", ["pi"])["models"]
    assert models[1]["id"] == "ollama/small:latest"
    assert "high" in models[1]["thinking_levels"]
    assert models[2]["thinking_levels"] == []


def test_claude_without_effort_flag_offers_only_default_thinking(monkeypatch):
    monkeypatch.delenv("TORCHBEARER_CLAUDE_COMMAND", raising=False)
    monkeypatch.setattr("tasks.capabilities.cli_output", lambda *args: "--model <model>")
    assert all(
        not model["thinking_levels"] for model in capabilities("claude", ["claude"])["models"]
    )


def test_availability_catalog_skips_model_probe(monkeypatch):
    from .cli import agent_catalog

    def unexpected(*_):
        raise AssertionError("Availability checks must not probe model capabilities")

    monkeypatch.setattr("tasks.capabilities.capabilities", unexpected)
    agents = agent_catalog(discover=False)
    assert agents
    assert all("available" in agent and "models" not in agent for agent in agents)
