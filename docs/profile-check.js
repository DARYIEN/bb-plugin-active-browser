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
