# Use a profile in a BB workflow

Choose a trusted task thread and set its execution machine explicitly. Sign in manually first. Run the entire browser sequence in one agent call. A new agent thread cannot inherit an open session ID.

Example workflow script for a local, disposable test profile named demo on a machine named studio.

[Example source](profile-check.js)

```js
export const meta = {
  name: "profile-check",
  description: "Verify a named profile can open a harmless page",
  phases: [{title: "Check"}]
}
const check = await agent(`Use bb active-browser in this thread. Run
bb active-browser open --backend local --headless --machine studio --profile demo --wait 20 --json
If it fails, stop and report failure. Otherwise use the returned id as SESSION.
Run bb active-browser run SESSION --script 'const page = await browser.getPage("main"); await page.goto("about:blank"); await page.evaluate(() => document.readyState)' --json
Always run bb active-browser close SESSION --json in this thread, even if the script fails.
Return only the readiness result and whether cleanup succeeded.`, {phase:"Check"})
return check

```

For a site-specific task, define a signed-out condition using a visible page element and ask the agent to stop if it appears. The agent can run `bb active-browser reminder --machine studio --profile demo` to flag the profile in Settings. After the owner signs in and a new task verifies success, add `--clear`. Do not send passwords, page contents or URLs to the reminder.

Other examples include checking a test dashboard after a deployment and confirming an export completed. Use separate profiles for separate test accounts. The plugin does not schedule workflows or make decisions on the owner's behalf.
