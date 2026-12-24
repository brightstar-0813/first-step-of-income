// ESLint: bug-class rules only (undefined names, unreachable code, duplicate keys, …), no style.
import globals from "globals";

const bugRules = {
  "no-undef": "error",
  "no-dupe-keys": "error",
  "no-dupe-else-if": "error",
  "no-duplicate-case": "error",
  "no-unreachable": "error",
  "no-const-assign": "error",
  "no-self-assign": "error",
  "no-self-compare": "error",
  "no-unsafe-finally": "error",
  "no-unsafe-negation": "error",
  "no-cond-assign": ["error", "except-parens"],
  "no-compare-neg-zero": "error",
  "no-func-assign": "error",
  "no-import-assign": "error",
  "no-loss-of-precision": "error",
  "no-sparse-arrays": "error",
  "no-unused-private-class-members": "error",
  "use-isnan": "error",
  "valid-typeof": "error",
  "getter-return": "error",
  "no-setter-return": "error",
  "for-direction": "error",
  "no-async-promise-executor": "error",
  "no-constant-binary-expression": "error",
  "no-invalid-regexp": "error",
  "no-misleading-character-class": "error",
  "no-redeclare": "error",
  "no-shadow-restricted-names": "error",
  "no-unused-vars": ["warn", { args: "none", caughtErrors: "none", varsIgnorePattern: "^_" }]
};

const browser = { ...globals.browser, ...globals.webextensions };

export default [
  { ignores: ["node_modules/**", "apps-script/**", "native-host/**", "people/.legacy-js/**"] },
  {
    files: ["**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: browser },
    rules: bugRules
  },
  {
    // Classic content scripts / page scripts (not ES modules).
    files: [
      "content/**/*.js",
      "content.js",
      "content-claude.js",
      "chatgpt-dom-harvest.js",
      "chatgpt-sentinel.js",
      "theme-boot.js"
    ],
    languageOptions: { sourceType: "script" }
  },
  {
    // UMD-style guard: `if (typeof module !== "undefined") module.exports = api` for node tests.
    files: ["chatgpt-sentinel.js", "codex-stream.js"],
    languageOptions: { globals: { module: "readonly" } }
  },
  {
    files: ["tests/**/*.js", "scripts/**/*.js", "eslint.config.js"],
    languageOptions: { globals: { ...globals.node, ...browser } }
  }
];
