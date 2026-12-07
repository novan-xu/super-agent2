import type { Page } from "playwright";

const fieldSelector = ".conv-main > .composer-wrap textarea.composer-editor-surface:visible";

async function simulateSafeArea(page: Page) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  return devtools;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

async function setVisualViewport(page: Page, height: number, offsetTop: number, scale = 1, event = "resize") {
  await page.evaluate(({ height, offsetTop, scale, event }) => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { configurable: true, value: height },
      offsetTop: { configurable: true, value: offsetTop },
      pageTop: { configurable: true, get: () => offsetTop + scrollY },
      scale: { configurable: true, value: scale },
    });
    viewport.dispatchEvent(new Event(event));
  }, { height, offsetTop, scale, event });
  await page.evaluate(nextFrame);
}

async function resetVisualViewport(page: Page) {
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    for (const key of ["height", "offsetTop", "pageTop", "scale"]) Reflect.deleteProperty(viewport, key);
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.evaluate(nextFrame);
}

export async function checkComposerKeyboard(page: Page, phone: boolean): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const composer = field.locator("xpath=ancestor::form");
  const app = page.locator("#app");
  const viewport = page.viewportSize()!;
  const keyboardHeight = viewport.height - 320;
  const inset = phone ? await simulateSafeArea(page) : undefined;
  await field.blur();
  await page.evaluate(nextFrame);
  const before = (await composer.boundingBox())!;
  const checkClosed = async () => {
    const box = (await composer.boundingBox())!;
    if (Math.abs(box.y + box.height - before.y - before.height) > 1) {
      throw new Error("The composer moved without a phone keyboard");
    }
  };
  const checkDocked = async (offsetTop: number, height = keyboardHeight) => {
    const shell = (await app.boundingBox())!;
    const box = (await composer.boundingBox())!;
    if (Math.abs(shell.y - offsetTop) > 1 || Math.abs(box.y + box.height - height - offsetTop) > 1) {
      const state = await field.evaluate((element) => ({
        focused: element === document.activeElement,
        innerHeight,
        viewport: { height: visualViewport!.height, top: visualViewport!.offsetTop, scale: visualViewport!.scale },
        viewportStyle: document.getElementById("app")!.getAttribute("style"),
        shellPadding: getComputedStyle(document.querySelector(".app")!).paddingBottom,
      }));
      throw new Error(`The composer does not meet the keyboard edge at ${height + offsetTop}px (${JSON.stringify({ shell, box, state })})`);
    }
  };
  try {
    await setVisualViewport(page, keyboardHeight, 0, 0.9999);
    if (phone) await checkDocked(0);
    else await checkClosed();
    await setVisualViewport(page, viewport.height, 0);
    await field.focus();
    await setVisualViewport(page, keyboardHeight, 36, 1.2);
    await checkClosed();
    await setVisualViewport(page, keyboardHeight, 36, 0.9999);
    if (!phone) {
      await checkClosed();
      return;
    }
    await checkDocked(36);
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.id = "keyboard-scroll-space";
      spacer.style.cssText = "position: absolute; top: 120vh; width: 1px; height: 1px;";
      document.body.append(spacer);
      window.scrollTo(0, 28);
    });
    await page.evaluate(nextFrame);
    if (await page.evaluate(() => scrollY) !== 28) throw new Error("The phone fixture could not pan the document");
    await setVisualViewport(page, keyboardHeight, 36, 1, "scroll");
    await checkDocked(36);
    await setVisualViewport(page, keyboardHeight, 0, 1, "scroll");
    await checkDocked(0);
    await field.blur();
    await checkDocked(0);
    await setVisualViewport(page, viewport.height, 36);
    await checkClosed();
    if (await page.evaluate(() => scrollY) !== 0) throw new Error("Closing the keyboard left the document panned");
    await page.evaluate(() => document.getElementById("keyboard-scroll-space")?.remove());
    await resetVisualViewport(page);
    await page.setViewportSize({ width: viewport.width, height: keyboardHeight });
    await page.evaluate(nextFrame);
    await checkDocked(0);
    await page.setViewportSize(viewport);
    await page.evaluate(nextFrame);
    await checkClosed();
    await page.evaluate(() => Object.defineProperty(navigator, "standalone", { configurable: true, value: true }));
    await setVisualViewport(page, viewport.height - 64, 0, 0.9999);
    await checkDocked(0, viewport.height - 64);
    await field.focus();
    await setVisualViewport(page, viewport.height - 24, 24);
    await checkClosed();
  } finally {
    await page.evaluate(() => {
      Reflect.deleteProperty(navigator, "standalone");
      document.getElementById("keyboard-scroll-space")?.remove();
    });
    await resetVisualViewport(page);
    await page.setViewportSize(viewport);
    await field.blur();
    await inset?.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 0 } });
    await inset?.detach();
  }
}

export async function showSimulatedKeyboard(page: Page): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const fullHeight = page.viewportSize()!.height;
  const keyboardHeight = 320;
  const visibleHeight = fullHeight - keyboardHeight;
  await field.fill("Keyboard layout check");
  await simulateSafeArea(page);
  await page.evaluate((offset) => { document.body.style.transform = `translateY(-${offset}px)`; }, keyboardHeight);
  await setVisualViewport(page, visibleHeight, keyboardHeight, 0.9999);
  await page.evaluate((top) => {
    const keyboard = document.createElement("div");
    keyboard.textContent = "Simulated keyboard area";
    keyboard.style.cssText = `position: fixed; inset: ${top}px 0 0; z-index: 99999; display: grid; place-items: center; border-top: 1px solid #a3a3a3; background: #e6e7eb; color: #4c4d54; font: 14px system-ui;`;
    document.documentElement.append(keyboard);
  }, visibleHeight);
}
