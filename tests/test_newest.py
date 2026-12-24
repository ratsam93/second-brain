"""python -m brain update gets the newest version of the program, with a real git and a project made up for the test."""

import io
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from brain import __main__ as entry, tools, update

TUNNEL = "image: cloudflare/cloudflared:{}\n"


class NewestTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        self.project, self.copy = folder / "project", folder / "copy"
        config = folder / "gitconfig"
        config.write_text("[user]\n\tname = Asha\n\temail = asha@example.com\n[init]\n\tdefaultBranch = main\n", encoding="utf-8")
        self.printed, self.ran, self.deploys = io.StringIO(), [], 0
        real = subprocess.run

        def run(command, **more):  # git is real, and nothing else runs
            if command[0] == "git":
                return real(command, **more)
            self.ran.append(" ".join(command[:2]))
            return subprocess.CompletedProcess(command, self.deploys if command[0] == "node" else 0, "", "")

        for patch in (mock.patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": str(config), "GIT_CONFIG_NOSYSTEM": "1"}),
                      mock.patch.object(tools, "PROJECT", self.copy), mock.patch.object(tools, "FOLDER", self.copy / ".tools"),
                      mock.patch.object(update.subprocess, "run", run), mock.patch("sys.stdout", self.printed)):
            patch.start()
            self.addCleanup(patch.stop)
        self.project.mkdir()
        self.git("init", "-q", at=self.project)
        self.publish("The first version", **{".gitignore": ".env\nvault/\n", "brain/ai.py": "one\n", update.COMPOSE: TUNNEL.format("2026.1.0")})
        self.git("clone", "-q", str(self.project), str(self.copy), at=folder)
        (self.copy / ".env").write_text("SERVER_KEY=mine", encoding="utf-8")
        (self.copy / "vault").mkdir()
        (self.copy / "vault" / "note.md").write_text("my note", encoding="utf-8")

    def git(self, *words, at=None):
        return subprocess.run(["git", *words], cwd=at or self.copy, check=True, capture_output=True, encoding="utf-8").stdout.strip()

    def publish(self, what, at=None, **files):
        at = at or self.project
        for name, text in files.items():
            (at / name).parent.mkdir(parents=True, exist_ok=True)
            (at / name).write_text(text, encoding="utf-8")
        self.git("add", "-A", at=at)
        self.git("commit", "-q", "-m", what, at=at)

    def code(self):
        return (self.copy / "brain/ai.py").read_text(encoding="utf-8")

    def refuses(self, words, **how):
        before = self.git("rev-parse", "HEAD")
        with self.assertRaisesRegex(SystemExit, words):
            update.run(**how)
        self.assertEqual(self.git("rev-parse", "HEAD"), before)
        self.assertEqual(self.ran, [], "nothing else was done either")

    def test_the_new_version_comes_first_then_the_servers_and_what_is_yours_stays(self):
        self.publish("Understands Marathi", **{"brain/ai.py": "two\n"})
        update.run(behind=False)
        self.assertEqual(self.code(), "two\n")
        self.assertEqual(self.ran, ["winget upgrade", "node server/deploy.mjs"])
        self.assertIn("Understands Marathi", self.printed.getvalue())
        self.assertEqual((self.copy / ".env").read_text(encoding="utf-8"), "SERVER_KEY=mine")
        self.assertEqual((self.copy / "vault" / "note.md").read_text(encoding="utf-8"), "my note")

    def test_a_guest_gets_it_too_and_no_server_is_touched(self):
        self.publish("New", **{"brain/ai.py": "two\n"})
        update.run(guest=True)
        self.assertEqual(self.code(), "two\n")
        self.assertEqual(self.ran, ["winget upgrade"])

    def test_with_nothing_new_the_rest_is_still_done(self):
        update.run(behind=False)
        self.assertIn("newest version already", self.printed.getvalue())
        self.assertEqual(self.ran, ["winget upgrade", "node server/deploy.mjs"])

    def test_changes_on_this_pc_are_never_touched(self):
        self.publish("New", **{"brain/ai.py": "two\n", ".gitignore": ".env\nvault/\n# more\n"})
        (self.copy / ".gitignore").write_text(".env\nvault/\nmine\n", encoding="utf-8")
        self.refuses(r"changed on this PC[\s\S]*\.gitignore[\s\S]*git stash", behind=False)
        self.refuses(r"changed on this PC", guest=True)
        self.assertIn("mine", (self.copy / ".gitignore").read_text(encoding="utf-8"))
        self.git("stash")
        (self.copy / "brain/ai.py").write_text("mine\n", encoding="utf-8")
        self.refuses("not committed yet", behind=False)
        self.assertEqual(self.code(), "mine\n")

    def test_commits_of_your_own_are_never_touched(self):
        self.publish("My own", at=self.copy, **{"brain/ai.py": "mine\n"})
        update.run(behind=False)  # the project has nothing new, so there is nothing to join
        self.ran.clear()
        self.publish("New", **{"other.txt": "x\n"})
        self.refuses(r"commits of its own[\s\S]*My own[\s\S]*git pull --rebase", behind=False)
        self.assertEqual(self.code(), "mine\n")

    def test_a_file_that_git_ignores_is_never_overwritten(self):
        (self.project / ".env").write_text("SERVER_KEY=theirs", encoding="utf-8")
        self.git("add", "-f", ".env", at=self.project)
        self.publish("A mistake")
        self.refuses("could not take the newest version", behind=False)
        self.assertEqual((self.copy / ".env").read_text(encoding="utf-8"), "SERVER_KEY=mine")

    def test_the_raised_tunnel_does_not_stand_in_the_way_the_next_time(self):
        self.publish(f"{update.TUNNEL}2026.12.2", at=self.copy, **{update.COMPOSE: TUNNEL.format("2026.12.2")})
        self.publish("New", **{"brain/ai.py": "two\n"})

        def raised():
            path = self.copy / update.COMPOSE
            self.assertIn("2026.1.0", path.read_text(encoding="utf-8"))
            path.write_text(TUNNEL.format("2026.12.3"), encoding="utf-8")
            return "2026.12.3"
        with mock.patch.object(update, "_tunnel", raised):
            update.run()
        self.assertEqual(self.git("log", "--format=%s").splitlines(), [f"{update.TUNNEL}2026.12.3", "New", "The first version"])
        self.assertEqual(self.code(), "two\n")

    def test_without_the_internet_nothing_is_done(self):
        self.git("remote", "set-url", "origin", str(self.project / "gone"))
        self.refuses("could not be fetched", behind=False)

    def test_a_copy_that_follows_nothing_stays_as_it_is(self):
        self.git("switch", "-q", "-c", "mine")
        update.run(behind=False)
        self.assertIn("follows no branch", self.printed.getvalue())
        self.assertEqual(self.ran, ["winget upgrade", "node server/deploy.mjs"])

    def test_a_version_that_is_refused_does_not_stay_on_this_pc(self):
        self.publish(f"{update.TUNNEL}2026.12.2", at=self.copy, **{update.COMPOSE: TUNNEL.format("2026.12.2")})
        self.publish("New", **{"brain/ai.py": "two\n"})
        before, self.deploys = self.git("rev-parse", "HEAD"), 1
        with self.assertRaisesRegex(SystemExit, "one from before again"):
            update.run(behind=False)
        self.assertEqual((self.code(), self.git("rev-parse", "HEAD"), self.git("status", "--porcelain")), ("one\n", before, ""))
        self.deploys = 0
        update.run(behind=False)
        self.assertEqual(self.code(), "two\n")

    def test_a_version_that_may_be_live_stays_and_the_way_back_is_said_every_time(self):
        self.publish("New", **{"brain/ai.py": "two\n"})
        before, self.deploys = self.git("rev-parse", "--short", "HEAD"), 3
        for _ in range(2):
            with self.assertRaisesRegex(SystemExit, f"Run this again.*git reset --keep {before} "):
                update.run(behind=False)
        self.assertEqual(self.code(), "two\n")
        self.deploys = 0
        update.run(behind=False)
        self.deploys = 3
        with self.assertRaises(SystemExit) as stopped:
            update.run(behind=False)
        self.assertNotIn("git reset", str(stopped.exception))

    def test_stopped_in_the_middle_the_refused_version_still_goes_away(self):
        self.publish("New", **{"brain/ai.py": "two\n"})
        with mock.patch.object(update, "_helpers", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            update.run(behind=False)
        self.assertEqual(self.code(), "two\n")
        self.deploys = 1
        with self.assertRaisesRegex(SystemExit, "one from before again"):
            update.run(behind=False)
        self.assertEqual(self.code(), "one\n")

    def test_a_commit_of_yours_is_not_taken_away(self):
        self.publish("New", **{"brain/ai.py": "two\n"})
        self.deploys = 3
        with self.assertRaises(SystemExit):
            update.run(behind=False)
        self.git("update-ref", "-d", update.LIVE)
        self.publish("Mine", at=self.copy, **{"brain/ai.py": "mine\n"})
        self.deploys = 1
        with self.assertRaisesRegex(SystemExit, "did not finish"):
            update.run(behind=False)
        self.assertEqual(self.code(), "mine\n")

    def test_a_refused_repair_keeps_the_way_to_the_last_good_version(self):
        good = self.git("rev-parse", "--short", "HEAD")
        for text, self.deploys in (("two", 3), ("three", 1), ("four", 3)):
            self.publish(text, **{"brain/ai.py": f"{text}\n"})
            with self.assertRaisesRegex(SystemExit, f"git reset --keep {good} "):
                update.run(behind=False)
            self.assertEqual(self.code(), "two\n" if text == "three" else f"{text}\n")

    def test_git_without_a_name_and_programs_that_fail_do_not_stop_it(self):
        Path(os.environ["GIT_CONFIG_GLOBAL"]).write_text("[user]\n\tuseConfigOnly = true\n", encoding="utf-8")

        def raised():
            (self.copy / update.COMPOSE).write_text(TUNNEL.format("2026.12.3"), encoding="utf-8")
            return "2026.12.3"
        with mock.patch.object(update, "_tunnel", raised):
            update.run()
        self.assertEqual((self.git("log", "-1", "--format=%s"), self.git("status", "--porcelain")), (f"{update.TUNNEL}2026.12.3", ""))
        self.ran.clear()
        (self.copy / ".tools").mkdir()
        with mock.patch.object(update, "_tunnel", side_effect=OSError), mock.patch.object(tools, "program", return_value=self.copy), \
                mock.patch.object(tools, "install", side_effect=subprocess.CalledProcessError(1, "pip")):
            update.run()
        self.assertIn("could not be looked up", self.printed.getvalue())
        self.assertEqual(self.ran[-1], "node server/deploy.mjs")

    def test_a_copy_without_its_history_still_gets_the_helper_programs(self):
        (self.copy / ".git").rename(self.copy / "gone")
        update.run()
        self.assertIn("without its history", self.printed.getvalue())
        self.assertEqual(self.ran, ["winget upgrade"])

    def test_the_owner_can_update_while_the_server_is_down(self):
        cfg = {"SERVER_URL": "http://127.0.0.1:9", "SERVER_KEY": "k", "VAULT_DIR": str(self.copy / "vault")}
        with mock.patch.object(update, "run") as run, mock.patch.object(entry, "from_file", dict):
            for more in ({"SERVER_KIND": "pc"}, {"DATABASE_ID": "x"}):
                with mock.patch.dict(os.environ, {**cfg, **more}):
                    entry.main(["update"])
            self.assertEqual([call.args[0] for call in run.call_args_list], [False, False])


if __name__ == "__main__":
    unittest.main()
