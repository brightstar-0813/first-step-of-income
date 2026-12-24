import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// LF on read: a Windows checkout (core.autocrlf) has CRLF and the wiring checks below match on LF.
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin captcha-widget[^\n]*\n([\s\S]*?)\/\/ @pure-end captcha-widget/.exec(src);
assert.ok(m, "captcha-widget block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.isInvisibleCaptchaWidget = isInvisibleCaptchaWidget;`, sandbox);
const { isInvisibleCaptchaWidget } = sandbox;

const ANCHOR = "https://www.google.com/recaptcha/api2/anchor?ar=1&k=KEY";
const ENTERPRISE_ANCHOR = "https://www.google.com/recaptcha/enterprise/anchor?ar=1&k=KEY";

test("invisible reCAPTCHA: badge-only widgets are not a CAPTCHA", () => {
  // <div class="g-recaptcha" data-size="invisible">
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", dataSize: "invisible" }), true);
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", dataSize: " Invisible " }), true);
  // Inline / in-host badge (256×60): the only anchor frame sits in .grecaptcha-badge.
  assert.equal(
    isInvisibleCaptchaWidget({
      tag: "DIV",
      hasBadge: true,
      frameCount: 1,
      anchors: [{ src: `${ENTERPRISE_ANCHOR}&size=invisible&cb=1`, inBadge: true }]
    }),
    true
  );
  assert.equal(
    isInvisibleCaptchaWidget({ tag: "DIV", frameCount: 1, anchors: [{ src: `${ANCHOR}&size=invisible`, inBadge: false }] }),
    true
  );
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", hasBadge: true, anchors: [] }), true);
  // Bound to the submit control.
  assert.equal(isInvisibleCaptchaWidget({ tag: "BUTTON", frameCount: 0 }), true);
  assert.equal(isInvisibleCaptchaWidget({ tag: "input" }), true);
  // Score-based key: a sitekey holder with nothing rendered, badge elsewhere on the page.
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", pageHasBadge: true, frameCount: 0 }), true);
});

test("visible widgets stay a CAPTCHA: checkbox, mixed, other vendors, unrendered host", () => {
  // "I'm not a robot" checkbox.
  assert.equal(
    isInvisibleCaptchaWidget({ tag: "DIV", frameCount: 1, anchors: [{ src: `${ANCHOR}&size=normal`, inBadge: false }] }),
    false
  );
  assert.equal(
    isInvisibleCaptchaWidget({
      tag: "DIV",
      dataSize: "compact",
      pageHasBadge: true,
      frameCount: 1,
      anchors: [{ src: `${ANCHOR}&size=compact`, inBadge: false }]
    }),
    false
  );
  // A checkbox next to a badge frame.
  assert.equal(
    isInvisibleCaptchaWidget({
      tag: "DIV",
      hasBadge: true,
      frameCount: 2,
      anchors: [
        { src: `${ANCHOR}&size=invisible`, inBadge: true },
        { src: `${ANCHOR}&size=normal`, inBadge: false }
      ]
    }),
    false
  );
  // hCaptcha / Turnstile hosts are judged by their size as before, badge or not.
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", otherVendor: true, pageHasBadge: true, frameCount: 0 }), false);
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", otherVendor: true, frameCount: 1 }), false);
  // A host with a frame that is not an anchor frame, or with no badge anywhere.
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", pageHasBadge: true, frameCount: 1 }), false);
  assert.equal(isInvisibleCaptchaWidget({ tag: "DIV", frameCount: 0 }), false);
  assert.equal(isInvisibleCaptchaWidget({}), false);
  assert.equal(isInvisibleCaptchaWidget(), false);
});

test("challenge frames are still checked first and the detector only reads the page", () => {
  const fn = /function hasActiveCaptchaChallenge\(\) \{([\s\S]*?)\n  \}\n/.exec(src);
  assert.ok(fn, "hasActiveCaptchaChallenge not found");
  const body = fn[1];
  const challengeAt = body.indexOf('iframe[src*="recaptcha"][src*="bframe"]');
  const widgetAt = body.indexOf("isInvisibleCaptchaWidget({");
  assert.ok(challengeAt > 0 && widgetAt > challengeAt, "open challenge frames must be checked before the widget rule");
  assert.ok(body.includes("if (w >= 120 && h >= 80) return true;"));
  assert.ok(body.includes("const anchor = anchorFrames.find((frame) => !inBadge(frame));"));
  // Read-only: no clicks, no value writes, no script calls into the CAPTCHA.
  assert.ok(!/\.click\(|nativeClick|clickChip|dispatchEvent|grecaptcha\.|\.value\s*=|\.remove\(|\.execute\(/.test(body));
});
