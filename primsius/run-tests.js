"use strict";

const { spawnSync } = require("node:child_process");

// The test suite is mock-only. Prevent ambient developer credentials from
// appearing as configured in local server fixtures or being used accidentally.
for (const key of ["GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY", "GLM_API_KEY"]) {
  delete process.env[key];
}

const result = spawnSync(process.execPath, ["--test"], { stdio: "inherit", env: process.env });
if (result.error) throw result.error;
process.exitCode = Number.isInteger(result.status) ? result.status : 1;
