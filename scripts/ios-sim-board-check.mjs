/**
 * Drives Safari in a booted iOS Simulator to a live game board and captures
 * the composited screen, once as shipped and once with the board forced back
 * into a preserve-3d context (the suspected cause of missing grid lines).
 *
 *   node scripts/ios-sim-board-check.mjs <url> <simulator-udid> <output-dir>
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { Builder, By, until } from "selenium-webdriver";

const [url, udid, outDir] = process.argv.slice(2);
if (!url || !udid || !outDir) throw new Error("usage: ios-sim-board-check.mjs <url> <udid> <output-dir>");
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const driver = await new Builder()
  .forBrowser("safari")
  .withCapabilities({
    browserName: "safari",
    platformName: "iOS",
    "safari:useSimulator": true,
    "safari:deviceUDID": udid
  })
  .build();

async function capture(name) {
  // The simulator screenshot shows what the GPU compositor actually put on screen.
  execFileSync("xcrun", ["simctl", "io", udid, "screenshot", `${outDir}/${name}-screen.png`]);
  writeFileSync(`${outDir}/${name}-webdriver.png`, await driver.takeScreenshot(), "base64");
}

async function clickButton(text) {
  const button = await driver.wait(until.elementLocated(By.xpath(`//button[contains(normalize-space(.), "${text}")]`)), 60_000);
  await driver.wait(until.elementIsVisible(button), 30_000);
  // Native WebDriver taps do not reach the page in Simulator Safari; synthesize the tap.
  await driver.executeScript(`
    const target = arguments[0];
    const rect = target.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "touch", isPrimary: true,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    target.click();`, button);
}

const report = {};
try {
  await driver.get(url);
  report.userAgent = await driver.executeScript("return navigator.userAgent");
  await clickButton("Local");
  await sleep(1500);
  await capture("1-setup");
  await clickButton("Start game");
  await driver.wait(until.elementLocated(By.css(".board-grid-lines")), 90_000);
  // Let the opening roll finish and the 3D dice layer settle.
  await sleep(25_000);

  const describeBoard = `
    const wrap = document.querySelector(".board-wrap");
    const lines = document.querySelector(".board-grid-lines");
    const rect = lines.getBoundingClientRect();
    return {
      wrapTransformStyle: getComputedStyle(wrap).transformStyle || getComputedStyle(wrap).webkitTransformStyle,
      linesRect: [rect.left, rect.top, rect.width, rect.height],
      devicePixelRatio: window.devicePixelRatio,
      viewport: [window.innerWidth, window.innerHeight],
      liveDiceReady: document.documentElement.className + " | " + document.body.className
    };`;

  report.fixed = await driver.executeScript(describeBoard);
  await capture("2-fixed-flat");

  await driver.executeScript(`
    const style = document.createElement("style");
    style.id = "force-preserve-3d";
    style.textContent = ".board-wrap { transform-style: preserve-3d !important; -webkit-transform-style: preserve-3d !important; }";
    document.head.appendChild(style);`);
  await sleep(3000);
  report.forcedPreserve3d = await driver.executeScript(describeBoard);
  await capture("3-old-preserve-3d");

  await driver.executeScript(`document.getElementById("force-preserve-3d").remove();`);
  await sleep(3000);
  await capture("4-fixed-flat-again");
} catch (error) {
  report.error = String(error?.stack ?? error);
  try { await capture("error"); } catch { /* best effort */ }
  process.exitCode = 1;
} finally {
  writeFileSync(`${outDir}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await driver.quit();
}
