import { describe, expect, it } from "vitest";
import { redact } from "@/lib/error-log";

describe("error reports hide secrets (audit OF-009)", () => {
  it("blanks tokens, keys, emails, logins and tunnel addresses", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
    const s = redact(
      `failed ${jwt} Bearer abcdefgh12345678 https://x.example/a?key=SECRET123&ok=1 me@mail.example ` +
        `https://user:pw@host.example/x https://brave-neon-cat.trycloudflare.com/og sk-abcdefghijklmnopqrstu`,
    );
    for (const bad of [jwt, "abcdefgh12345678", "SECRET123", "me@mail.example", "user:pw", "brave-neon-cat", "sk-abcdefghijklmnopqrstu"])
      expect(s).not.toContain(bad);
    expect(s).toContain("ok=1");
  });

  it("walks objects and hides secret-named fields", () => {
    const out = redact({ a: { token: "x", list: ["me@mail.example"] }, n: 3, url: "/p?access_token=zzz" });
    expect(out).toEqual({ a: { token: "[hidden]", list: ["[email]"] }, n: 3, url: "/p?access_token=[hidden]" });
  });
});
