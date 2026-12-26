"""Self-test for og_cloud.py (Claude and ChatGPT on the owner's plans):  python scripts/test_og_cloud.py"""
import importlib.util, json, os, subprocess, sys, tempfile, time, unittest

spec = importlib.util.spec_from_file_location("ogc", os.path.join(os.path.dirname(os.path.abspath(__file__)), "og_cloud.py"))
ogc = importlib.util.module_from_spec(spec); spec.loader.exec_module(ogc)

SETUP = {"exe": "claude.exe", "token": ""}
Q = {"who": "claude", "prompt": "Plan a site about secret-topic", "why": "plan"}


def codex_says(text="", wrong="", code=0):
    lines = [{"type": "thread.started"}]
    if text:
        lines.append({"type": "item.completed", "item": {"type": "agent_message", "text": text}})
    lines.append({"type": "turn.failed", "error": {"message": wrong}} if wrong else {"type": "turn.completed"})
    return subprocess.CompletedProcess([], code, "\n".join(json.dumps(x) for x in lines), "")


def limits(*used, credits=False, reached=None):
    keys = ("primary", "secondary")
    return {"rateLimits": {**{k: {"usedPercent": u, "windowDurationMins": m} for k, u, m in zip(keys, used, (300, 10080))},
                           "credits": {"hasCredits": credits}, "rateLimitReachedType": reached}}


class Fake:
    """Stands in for both programs; remembers everything it was started with."""
    def __init__(self, login="Logged in using ChatGPT", claude="A plan", codex="A plan", state="ok", left=80, credits=False):
        self.login, self.claude, self.codex, self.state, self.left, self.credits = login, claude, codex, state, left, credits
        self.account, self.limits = {"account": {"type": "chatgpt", "planType": "plus"}}, limits(20, 40)
        self.now, self.calls, self.logs, self.checks = 1000.0, [], [], 0

    def run(self, args, **kw):
        self.calls.append((args, kw))
        if "login" in args:
            return subprocess.CompletedProcess(args, 0 if self.login.startswith("Logged in") or self.login.startswith("API") else 1, "", self.login + "\n")
        got = self.codex if "exec" in args else self.claude
        self.now += 2
        if isinstance(got, BaseException):
            raise got
        if isinstance(got, subprocess.CompletedProcess):
            return got
        return codex_says(got) if "exec" in args else subprocess.CompletedProcess(args, 0, json.dumps({"type": "result", "is_error": False, "result": got}), "")

    def allowance(self, setup, run):
        self.checks += 1
        usage = {"left": self.left, "window": "weekly", "credits": self.credits} if self.state in ("ok", "low") else None
        return {"state": self.state, "usage": usage, "setup": setup}

    def cloud(self):
        return ogc.Cloud(log=self.logs.append, run=self.run, clock=lambda: self.now, claude=lambda: SETUP, codex=lambda: "codex.exe",
                         account=lambda exe, env: (self.account, self.limits), allowance=self.allowance)

    def asked(self):
        return [a for a, _ in self.calls if "login" not in a]


class CloudTests(unittest.TestCase):
    def test_both_answer(self):
        f = Fake()
        c = f.cloud()
        for who in ogc.WHO:
            code, d = c.ask({**Q, "who": who, "system": "Be brief."})
            self.assertEqual((code, d), (200, {"text": "A plan", "who": who, "ms": 2000}))
        for args, kw in f.calls[-3:]:
            if "login" not in args:
                self.assertIn("secret-topic", kw["input"])   # by stdin, never on the command line
                self.assertNotIn("secret-topic", " ".join(args))
        self.assertNotIn("secret-topic", " ".join(f.logs))
        self.assertNotIn("A plan", " ".join(f.logs))

    def test_no_key_reaches_either_program(self):
        keys = {"ANTHROPIC_API_KEY": "k", "OPENAI_API_KEY": "k", "CODEX_API_KEY": "k", "CODEX_ACCESS_TOKEN": "k", "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_PROFILE": "x"}
        old = dict(os.environ)
        os.environ.update(keys)
        try:
            f = Fake()
            c = f.cloud()
            c.ask(Q)
            c.ask({**Q, "who": "chatgpt"})
        finally:
            os.environ.clear()
            os.environ.update(old)
        self.assertEqual(len(f.calls), 3)
        for _, kw in f.calls:
            self.assertFalse(set(keys) & set(kw["env"]))

    def test_codex_runs_with_everything_off(self):
        a = ogc.codex_args("codex.exe")
        for flag in ("--ephemeral", "--ignore-user-config", "--ignore-rules", "features.shell_tool=false", 'web_search="disabled"', 'forced_login_method="chatgpt"'):
            self.assertIn(flag, a)
        self.assertEqual((a[a.index("--sandbox") + 1], a[-1]), ("read-only", "-"))

    def test_only_a_plan_sign_in_counts(self):
        for login, account, note in (("API key configured - sk-1***9", None, "paid key"), ("Not logged in", None, "signed out"),
                                     ("Logged in using access token", None, "paid key"),
                                     ("Logged in using ChatGPT", {"account": {"type": "apiKey"}}, "signed out"),
                                     ("Logged in using ChatGPT", None, "couldn't be read"),
                                     ("Logged in using ChatGPT", {"account": {"type": "chatgpt", "planType": "enterprise_cbp_usage_based"}}, "charged by use")):
            f = Fake(login=login)
            f.account = account
            code, d = f.cloud().ask({**Q, "who": "chatgpt"})
            self.assertEqual((code, f.asked()), (503, []), login)
            self.assertIn(note, d["error"])
            self.assertNotIn("sk-1", " ".join(f.logs) + d["error"])

    def test_stops_before_the_allowance_runs_out(self):
        for lim, code in ((limits(20, 71), 429), (limits(70, 0), 429), (limits(1, 1, reached="rate_limit_reached"), 429), ({}, 503), (None, 503), (limits(69, 10), 200)):
            f = Fake()
            f.limits = lim
            got, d = f.cloud().ask({**Q, "who": "chatgpt"})
            self.assertEqual((got, bool(f.asked()), d.get("low", False)), (code, code == 200, code == 429))
        for state, code in (("low", 429), ("unknown", 503), ("signed_out", 503), ("none", 503)):
            f = Fake(state=state, left=10)
            self.assertEqual((f.cloud().ask(Q)[0], f.asked()), (code, []))

    def test_allowance_is_read_again_after_five_minutes(self):
        f = Fake()
        c = f.cloud()
        c.ask(Q)
        c.ask(Q)
        self.assertEqual(f.checks, 1)
        f.now += 301
        f.state = "low"
        self.assertEqual(c.ask(Q)[0], 429)

    def test_used_up_and_signed_out_answers_rest(self):
        bad = subprocess.CompletedProcess([], 1, json.dumps({"type": "result", "is_error": True, "result": "You've hit your weekly limit"}), "")
        for f, who, code, rest in ((Fake(claude=bad), "claude", 429, 900), (Fake(codex=codex_says(wrong="You\u2019ve hit your usage limit.", code=1)), "chatgpt", 429, 900),
                                   (Fake(codex=codex_says(wrong="401 Unauthorized", code=1)), "chatgpt", 503, 300)):
            c = f.cloud()
            self.assertEqual(c.ask({**Q, "who": who})[0], code)
            n = len(f.calls)
            self.assertEqual(c.ask({**Q, "who": who})[0], code)
            self.assertEqual(len(f.calls), n)  # not asked again
            f.now += rest + 1
            c.ask({**Q, "who": who})
            self.assertGreater(len(f.calls), n)

    def test_words_in_the_question_dont_look_like_a_limit(self):
        f = Fake(codex=subprocess.CompletedProcess([], 1, "", "odd crash"))
        self.assertEqual(f.cloud().ask({**Q, "who": "chatgpt", "prompt": "explain a usage limit"})[0], 502)

    def test_schema_and_bad_answers(self):
        f = Fake(claude='Here:\n```json\n{"a": 1}\n```')
        code, d = f.cloud().ask({**Q, "schema": {"type": "object"}})
        self.assertEqual((code, json.loads(d["text"])), (200, {"a": 1}))
        self.assertIn('{"type": "object"}', f.calls[-1][1]["input"])
        self.assertEqual(Fake(claude="no json").cloud().ask({**Q, "schema": {"type": "object"}})[0], 502)
        self.assertEqual(Fake(claude=subprocess.TimeoutExpired("c", 1)).cloud().ask(Q)[0], 504)
        self.assertEqual(Fake(codex=subprocess.TimeoutExpired("c", 1)).cloud().ask({**Q, "who": "chatgpt"})[0], 504)
        self.assertEqual(Fake(codex=OSError("x")).cloud().ask({**Q, "who": "chatgpt"})[0], 503)
        self.assertEqual(ogc.only_json("[1, 2]"), "[1, 2]")

    def test_checks_what_it_is_sent(self):
        f = Fake()
        c = f.cloud()
        for body in (None, {}, {**Q, "who": "grok"}, {**Q, "why": "fun"}, {**Q, "prompt": " "}, {**Q, "prompt": 5}, {**Q, "system": 5}, {**Q, "schema": "x"}):
            self.assertEqual(c.ask(body)[0], 400)
        self.assertEqual(c.ask({**Q, "prompt": "x" * 60_001})[0], 413)
        self.assertEqual(f.calls, [])

    def test_one_at_a_time(self):
        f = Fake()
        c = f.cloud()
        inner = []
        real = f.run
        c.run = lambda args, **kw: (inner.append(c.ask(Q)[0]), real(args, **kw))[1]
        self.assertEqual(c.ask(Q)[0], 200)
        self.assertEqual(inner, [409])
        c.run = real
        self.assertEqual(c.ask(Q)[0], 200)

    def test_addresses_and_keys_stay_home(self):
        out = ogc.build_prompt("open http://192.168.1.20:11500 or 100.101.2.3 or my-pc.tail1.ts.net with " + "sk-" + "made-up-" * 4 + ", version 1.10.2.3 and 8.8.8.8")
        for gone in ("192.168", "100.101", "ts.net", "made-up"):
            self.assertNotIn(gone, out)
        self.assertIn("1.10.2.3", out)
        self.assertIn("8.8.8.8", out)

    def test_status_is_at_once_then_fills_in(self):
        f = Fake(credits=True)
        f.limits = limits(20, 75, credits=True)
        c = f.cloud()
        self.assertEqual(c.status()["claude"], {"ready": False, "low": False, "note": "Checking"})
        for _ in range(200):
            if len(c._seen) == 2 and not c._refreshing:
                break
            time.sleep(0.01)
        s = c.status()
        self.assertEqual((s["claude"]["ready"], s["claude"]["low"]), (True, False))
        self.assertIn("80% of the weekly allowance left", s["claude"]["note"])
        self.assertIn("switch them off at claude.ai", s["claude"]["note"])
        self.assertEqual((s["chatgpt"]["ready"], s["chatgpt"]["low"]), (True, True))
        self.assertIn("Only 25% of the weekly", s["chatgpt"]["note"])

    def test_a_check_that_breaks_means_dont_ask(self):
        f = Fake()
        c = f.cloud()
        c.account = lambda *_: 1 / 0
        self.assertEqual((c.ask({**Q, "who": "chatgpt"})[0], f.asked()), (503, []))

    def test_finds_codex(self):
        d = tempfile.mkdtemp()
        none = {"local": d, "appdata": d, "which": lambda _: None}
        self.assertIsNone(ogc.find_codex(**none))
        self.assertIsNone(ogc.find_codex(d, d, lambda _: os.path.join(d, "codex.cmd")))
        for parts in (("npm", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin"),
                      ("Programs", "OpenAI", "Codex", "bin")):
            exe = os.path.join(d, *parts, "codex.exe")
            os.makedirs(os.path.dirname(exe))
            open(exe, "w").close()
            self.assertEqual(ogc.find_codex(**none), exe)

    @unittest.skipUnless(os.name == "nt", "starts a Windows batch file")
    def test_reads_the_account_the_way_codex_apps_do(self):
        d = tempfile.mkdtemp()
        with open(os.path.join(d, "server.py"), "w") as f:
            f.write("import sys, json\nready = False\nfor line in sys.stdin:\n    m = json.loads(line)\n"
                    "    if m['method'] == 'initialized': ready = True; print(json.dumps({'method': 'note', 'params': {}}), flush=True)\n"
                    "    elif 'id' in m: print(json.dumps({'id': m['id'], 'result': {'said': m['method'], 'ready': ready}}), flush=True)\n")
        exe = os.path.join(d, "codex.bat")
        with open(exe, "w") as f:
            f.write(f'@"{sys.executable}" "{os.path.join(d, "server.py")}"\n')
        account, lim = ogc.codex_account(exe, dict(os.environ), 20)
        self.assertEqual((account, lim), ({"said": "account/read", "ready": True}, {"said": "account/rateLimits/read", "ready": True}))

    def test_sign_in_files(self):
        for who, login, installer in (("claude", "auth login --claudeai", "https://claude.ai/install.ps1"), ("chatgpt", '"%EXE%" login\n', "https://chatgpt.com/codex/install.ps1")):
            t = ogc.sign_in_bat(who)
            t.encode("ascii")
            self.assertIn(login, t)
            self.assertIn(installer, t)
            self.assertNotIn("--console", t)
            self.assertNotIn("--with-api-key", t)
            self.assertIn("never pay extra", t)
            self.assertLess(t.index("ANTHROPIC"), t.index(login))  # keys are cleared before the program starts
            worked, failed = t[t.index("\n:worked"):t.index("\n:find")], t[t.index("\n:failed"):]
            self.assertIn('del "%~f0"', worked)
            self.assertNotIn("del ", failed)
            for label in ("find", "worked", "failed"):
                self.assertIn(f"\n:{label}\n", t)


if __name__ == "__main__":
    unittest.main()
