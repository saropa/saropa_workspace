"""Tests for the Qwen engine's endpoint, model options and prompt text.

Pure functions only: nothing here opens a connection, starts Ollama or
translates anything.
"""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import qwen_engine as q  # noqa: E402
import semantic_check as sc  # noqa: E402


class TestOllamaBaseUrl(unittest.TestCase):
    def test_default_when_unset_or_blank(self) -> None:
        for env in ({}, {"OLLAMA_HOST": "  "}):
            with mock.patch.dict(os.environ, env, clear=True):
                self.assertEqual(q.ollama_base_url(), "http://localhost:11434")

    def test_reads_ollama_host_from_environment(self) -> None:
        with mock.patch.dict(os.environ, {"OLLAMA_HOST": "gpu-box:9000"}):
            self.assertEqual(q.ollama_base_url(), "http://gpu-box:9000")

    def test_accepted_forms(self) -> None:
        cases = {
            "127.0.0.1": "http://127.0.0.1:11434",
            ":12345": "http://localhost:12345",
            "0.0.0.0": "http://localhost:11434",
            "https://ollama.example": "https://ollama.example:443",
            "http://host:8080/proxy/": "http://host:8080/proxy",
            "::1": "http://[::1]:11434",
            "[::]:7000": "http://localhost:7000",
        }
        for raw, want in cases.items():
            self.assertEqual(q.ollama_base_url(raw), want, raw)

    def test_invalid_port_fails_loudly(self) -> None:
        with self.assertRaises(ValueError):
            q.ollama_base_url("host:notaport")

    def test_semantic_check_uses_the_same_endpoint(self) -> None:
        # Captures the request instead of sending it.
        seen: list[str] = []

        def fake_urlopen(req, timeout):  # noqa: ARG001
            seen.append(req.full_url)
            raise OSError("stop before any network use")

        with mock.patch.dict(os.environ, {"OLLAMA_HOST": "gpu-box:9000"}), \
             mock.patch.object(sc.urllib.request, "urlopen", side_effect=fake_urlopen):
            with self.assertRaises(OSError):
                sc.embed(["a"], "m")
        self.assertEqual(seen, ["http://gpu-box:9000/api/embed"])


class TestModelOptions(unittest.TestCase):
    def test_defaults(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(
                q._model_options(),
                {"temperature": q._QWEN_DEFAULT_TEMPERATURE, "num_ctx": q._QWEN_DEFAULT_NUM_CTX},
            )

    def test_env_overrides_are_clamped_and_tolerant(self) -> None:
        env = {"SAROPA_QWEN_NUM_CTX": "999999", "SAROPA_QWEN_TEMPERATURE": "x"}
        with mock.patch.dict(os.environ, env):
            opts = q._model_options()
        self.assertEqual(opts["num_ctx"], q._QWEN_NUM_CTX_RANGE[1])
        self.assertEqual(opts["temperature"], q._QWEN_DEFAULT_TEMPERATURE)


class TestPromptText(unittest.TestCase):
    def test_prompt_describes_this_extension(self) -> None:
        prompt = q._build_prompt("Open the file", "de")
        self.assertTrue(prompt.startswith(q._PROMPT_CONTEXT))
        self.assertIn("Saropa Workspace", prompt)
        # The copied saropa_lints description must be gone.
        self.assertNotIn("lint rules", prompt)
        self.assertNotIn("Dart/Flutter", prompt)

    def test_portuguese_and_chinese_variants_named(self) -> None:
        self.assertIn("Brazilian Portuguese", q._build_prompt("Open", "pt"))
        self.assertIn("Mainland China", q._build_prompt("Open", "zh"))


if __name__ == "__main__":
    unittest.main()
