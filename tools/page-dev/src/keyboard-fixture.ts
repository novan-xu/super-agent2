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
      scale: { configurable: true, value: scale },
    });
    viewport.dispatchEvent(new Event(event));
  }, { height, offsetTop, scale, event });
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
  const checkDocked = async (offsetTop: number) => {
    const shell = (await app.boundingBox())!;
    const box = (await composer.boundingBox())!;
    if (Math.abs(shell.y - offsetTop) > 1 || Math.abs(box.y + box.height - keyboardHeight - offsetTop) > 1) {
      const state = await field.evaluate((element) => ({
        focused: element === document.activeElement,
        innerHeight,
        viewport: { height: visualViewport!.height, top: visualViewport!.offsetTop, scale: visualViewport!.scale },
        viewportStyle: document.getElementById("app")!.getAttribute("style"),
        shellPadding: getComputedStyle(document.querySelector(".app")!).paddingBottom,
      }));
      throw new Error(`The composer does not meet the keyboard edge at ${keyboardHeight + offsetTop}px (${JSON.stringify({ shell, box, state })})`);
    }
  };
  try {
    await setVisualViewport(page, keyboardHeight, 0);
    await checkClosed();
    await setVisualViewport(page, viewport.height, 0);
    await field.focus();
    await setVisualViewport(page, keyboardHeight, 36, 1.2);
    await checkClosed();
    await setVisualViewport(page, keyboardHeight, 36);
    if (!phone) {
      await checkClosed();
      return;
    }
    await checkDocked(36);
    await setVisualViewport(page, keyboardHeight, 0, 1, "scroll");
    await checkDocked(0);
    await page.setViewportSize({ width: viewport.width, height: keyboardHeight });
    await page.evaluate(nextFrame);
    await checkDocked(0);
    await field.blur();
    await checkDocked(0);
    await page.setViewportSize(viewport);
    await setVisualViewport(page, viewport.height, 36);
    await checkClosed();
  } finally {
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      for (const key of ["height", "offsetTop", "scale"]) Reflect.deleteProperty(viewport, key);
      viewport.dispatchEvent(new Event("resize"));
    });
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
  await setVisualViewport(page, visibleHeight, keyboardHeight);
  await page.evaluate((top) => {
    const keyboard = document.createElement("div");
    keyboard.textContent = "Simulated keyboard area";
    keyboard.style.cssText = `position: fixed; inset: ${top}px 0 0; z-index: 99999; display: grid; place-items: center; border-top: 1px solid #a3a3a3; background: #e6e7eb; color: #4c4d54; font: 14px system-ui;`;
    document.documentElement.append(keyboard);
  }, visibleHeight);
}
