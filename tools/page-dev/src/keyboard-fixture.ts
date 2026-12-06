import type { Page } from "playwright";

const fieldSelector = ".conv-main > .composer-wrap textarea.composer-editor-surface:visible";
const safeArea = ".app { padding-bottom: 34px; }";

function addSafeArea(page: Page) {
  return page.evaluateHandle((rule) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rule);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return sheet;
  }, safeArea);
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
}

export async function checkComposerKeyboard(page: Page, phone: boolean): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const composer = field.locator("xpath=ancestor::form");
  const app = page.locator("#app");
  const viewport = page.viewportSize()!;
  const keyboardHeight = viewport.height - 320;
  const inset = phone ? await addSafeArea(page) : undefined;
  await field.blur();
  const before = (await composer.boundingBox())!;
  const checkClosed = async () => {
    if (await app.getAttribute("data-composer-keyboard") !== null || Math.abs((await composer.boundingBox())!.y - before.y) > 1) {
      throw new Error("The composer moved without a phone keyboard");
    }
  };
  const checkDocked = async (offsetTop: number) => {
    const shell = (await app.boundingBox())!;
    const box = (await composer.boundingBox())!;
    if (Math.abs(shell.y - offsetTop) > 1 || Math.abs(box.y + box.height - keyboardHeight - offsetTop) > 1) {
      throw new Error(`The composer does not meet the keyboard edge at ${keyboardHeight + offsetTop}px (bottom: ${box.y + box.height}px)`);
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
    await inset?.evaluate((sheet) => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((current) => current !== sheet); });
    await inset?.dispose();
  }
}

export async function showSimulatedKeyboard(page: Page): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const fullHeight = page.viewportSize()!.height;
  const keyboardHeight = 320;
  const visibleHeight = fullHeight - keyboardHeight;
  await field.fill("Keyboard layout check");
  const inset = await addSafeArea(page);
  await inset.dispose();
  await page.evaluate((offset) => { document.body.style.transform = `translateY(-${offset}px)`; }, keyboardHeight);
  await setVisualViewport(page, visibleHeight, keyboardHeight);
  await page.evaluate((top) => {
    const keyboard = document.createElement("div");
    keyboard.textContent = "Simulated keyboard area";
    keyboard.style.cssText = `position: fixed; inset: ${top}px 0 0; z-index: 99999; display: grid; place-items: center; border-top: 1px solid #a3a3a3; background: #e6e7eb; color: #4c4d54; font: 14px system-ui;`;
    document.documentElement.append(keyboard);
  }, visibleHeight);
}
