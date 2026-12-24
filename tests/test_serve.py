"""The server on this PC: started, started again, given only what it needs, and looked at by the doctor."""

import io
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from brain import doctor, serve, tools, update
from brain.__main__ import main
from tests import test_upkeep


serve_node = serve._node


class ServeTest(unittest.TestCase):
    """Runs a small real program in place of the server."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.env = self.folder / ".env"
        self.env.write_text("A=1", encoding="utf-8")
        self.starts = self.folder / "starts"
        for patch in (mock.patch.object(serve, "DATA", self.folder / "data"), mock.patch.object(serve, "NODE", self.folder / "server.py"),
                      mock.patch.object(serve, "WATCHED", (self.env, self.folder / "version")),
                      mock.patch.object(serve, "_node", lambda: sys.executable)):
            patch.start()
            self.addCleanup(patch.stop)

    def run_it(self, program, settings=None, pause=None):
        # node gets one option before the file. Python takes -B there.
        real = subprocess.Popen
        with mock.patch.object(serve.subprocess, "Popen", lambda args, **how: real([args[0], "-B", *args[2:]], **how)):
            (self.folder / "server.py").write_text(program, encoding="utf-8")
            return serve.run(lambda: settings or {}, subprocess.DEVNULL, pause or (lambda _: None))

    def test_after_a_crash_it_is_started_again_later_and_later(self):
        waited = []
        code = self.run_it(f"p = r'{self.starts}'\nopen(p, 'a').write('x')\nraise SystemExit(3 if len(open(p).read()) > 3 else 1)",
                           pause=lambda s: s != 2 and waited.append(s))
        self.assertEqual((code, self.starts.read_text(), waited), (serve.TAKEN, "x" * 8, [5] * 14 + [10] * 4))

    def test_a_repaired_version_does_not_wait(self):
        waited = []

        def pause(seconds):
            if seconds == 5:
                waited.append(5)
                if len(waited) == 7:
                    (self.folder / "version").write_text("repaired", encoding="utf-8")
        code = self.run_it(f"import os\nraise SystemExit(2 if os.path.exists(r'{self.folder / 'version'}') else 1)", pause=pause)
        self.assertEqual((code, len(waited)), (serve.WRONG, 7))

    def test_a_changed_setting_starts_it_anew(self):
        def pause(_):
            if self.starts.exists() and self.starts.read_text() == "x":
                self.env.write_text("A=2 and more", encoding="utf-8")
                os.utime(self.env, (1, 1))
        code = self.run_it(f"import time\np = r'{self.starts}'\nopen(p, 'a').write('x')\nif len(open(p).read()) > 1: raise SystemExit(2)\ntime.sleep(20)",
                           pause=pause)
        self.assertEqual((code, self.starts.read_text()), (serve.WRONG, "xx"))

    def test_it_gets_what_it_needs_and_no_other_secret(self):
        with mock.patch.dict(os.environ, {"GROQ_API_KEY": "of another program", "MCP_KEY": "old"}):
            given = serve._environment({"TELEGRAM_BOT_TOKEN": "t", "SERVER_KEY": "k", "BACKUP_KEY": "b", "ZAI_API_KEY": "z"})
        self.assertEqual((given["PC_KEY"], given["TELEGRAM_BOT_TOKEN"], given["ZAI_API_KEY"]), ("k", "t", "z"))
        for name in ("BACKUP_KEY", "GROQ_API_KEY", "MCP_KEY"):
            self.assertNotIn(name, given)

    @unittest.skipUnless(os.name == "nt", "Windows")
    def test_an_old_node_that_stands_first_is_passed_over(self):
        for name, said in (("old", "v18.1.0"), ("new", "v24.2.0")):
            (self.folder / name).mkdir()
            (self.folder / name / "node.cmd").write_text(f"@echo {said}", encoding="utf-8")
        real = serve_node
        with mock.patch.dict(os.environ, {"PATH": f"{self.folder / 'old'};{self.folder / 'new'}"}):
            self.assertIn("new", Path(real()).parts)
        with mock.patch.dict(os.environ, {"PATH": str(self.folder / "old")}):
            self.assertIsNone(real())

    def test_a_failure_before_the_start_is_in_the_log(self):
        cfg = {"SERVER_KIND": "pc", "TELEGRAM_BOT_TOKEN": "t", "OWNER_ID": "7", "SERVER_KEY": "k"}
        before = sys.stdout, sys.stderr
        try:
            with mock.patch("brain.__main__.settings", lambda: cfg), mock.patch.object(serve, "_node", lambda: None), \
                    self.assertRaises(SystemExit) as end:
                main(["serve", "--log"])
            print(end.exception.code, file=sys.stderr, flush=True)  # as Python itself does at the end
            sys.stderr.close()
        finally:
            sys.stdout, sys.stderr = before
        self.assertIn("Install Node.js", (self.folder / "data/server.log").read_text(encoding="utf-8"))

    def test_a_key_of_another_program_is_not_ours(self):
        from brain.__main__ import settings
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "of another program", "VAULT_DIR": "D:/v"}):
            cfg = settings()
        self.assertNotEqual(cfg.get("GEMINI_API_KEY"), "of another program")
        self.assertEqual(cfg["VAULT_DIR"], "D:/v")

    def test_only_where_the_server_is_on_this_pc(self):
        with mock.patch("brain.__main__.settings", lambda: {"TELEGRAM_BOT_TOKEN": "t", "OWNER_ID": "7", "SERVER_KEY": "k"}), \
                mock.patch.object(serve, "run") as run, self.assertRaisesRegex(SystemExit, "not on this PC"):
            main(["serve"])
        run.assert_not_called()


class DoctorHomeTest(test_upkeep.DoctorTest):
    """Everything the doctor says about a server at Cloudflare holds here too, so only the difference is tested."""

    def setUp(self):
        super().setUp()
        self.cfg.update(SERVER_KIND="pc", SERVER_URL="http://127.0.0.1:8799", GROQ_API_KEY="g")
        for name in ("DATABASE_ID", "VPS_URL", "VPS_SSH"):
            self.cfg.pop(name)
        self.accepts = mock.Mock(return_value=True)
        patch = mock.patch.object(doctor, "_accepts", lambda *given: self.accepts(*given))
        patch.start()
        self.addCleanup(patch.stop)
        self.said["powershell"] = "Running\n"

    test_a_guest_is_not_told_to_mend_what_is_the_owners = None
    test_a_guest_with_a_wrong_key_only_hears_of_the_key = None
    test_each_problem_says_what_to_do = None

    def test_what_is_different(self):
        self.said["powershell"] = "Ready"
        self.assertIn("evening.ps1 -Server", self.look())
        self.versions = mock.Mock(side_effect=OSError)
        self.assertIn("data\\server.log", self.look())
        self.cfg["SERVER_KIND"] = "own"
        self.assertIn("home/compose.yml up -d", self.look())

    def test_the_free_ais(self):
        self.accepts.return_value = False
        said = self.look()
        self.assertIn("Groq does not accept GROQ_API_KEY", said)
        self.accepts.assert_called_once_with("https://api.groq.com/openai/v1/models", "g")
        self.cfg["GROQ_API_KEY"] = ""
        self.assertIn("only gets you the closest notes", self.look())

    def test_it_knows_every_ai_of_the_server_and_so_do_the_pages(self):
        code = (tools.PROJECT / "server/src/providers.js").read_text(encoding="utf-8")
        found = doctor.other_ais()
        self.assertEqual([key for _, key, _, _ in found], re.findall(r'\bkey: "(\w+)"', code))
        self.assertTrue(all(url.startswith("https://") and get.startswith("https://") for _, _, url, get in found))
        example = (tools.PROJECT / ".env.example").read_text(encoding="utf-8")
        guide = (tools.PROJECT / "SETUP.md").read_text(encoding="utf-8")
        for name, key, _, get in found:
            self.assertIn(f"\n{key}=\n", example)
            self.assertIn(get, example)
            self.assertIn(name, guide)


class UpdateHomeTest(unittest.TestCase):
    def test_without_a_server_behind_cloudflare_no_tunnel_is_touched(self):
        done = subprocess.CompletedProcess([], 0, "")
        with mock.patch.object(update, "_run", return_value=done), mock.patch.object(update, "_tunnel") as tunnel, \
                mock.patch.object(tools, "program", lambda _: Path("none")), mock.patch("sys.stdout", io.StringIO()):
            update.run(behind=False)
        tunnel.assert_not_called()


if __name__ == "__main__":
    unittest.main()
