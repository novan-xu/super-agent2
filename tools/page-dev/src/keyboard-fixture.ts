import type { Locator, Page } from "playwright";

const fieldSelector = ".conv-main > .composer-wrap textarea.composer-editor-surface:visible";

async function simulateSafeArea(page: Page) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  return devtools;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function bounds(locator: Locator) {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

async function setVisualViewport(page: Page, height: number, offsetTop: number, scale = 1, event: string | null = "resize", pageTop?: number) {
  await page.evaluate(({ height, offsetTop, scale, event, pageTop }) => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { configurable: true, value: height },
      offsetTop: { configurable: true, value: offsetTop },
      pageTop: { configurable: true, get: () => pageTop ?? offsetTop + scrollY },
      scale: { configurable: true, value: scale },
    });
    if (event !== null) viewport.dispatchEvent(new Event(event));
  }, { height, offsetTop, scale, event, pageTop });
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
  const menu = page.locator(".phone-menu-button:visible").first();
  const viewport = page.viewportSize()!;
  const keyboardHeight = viewport.height - 320;
  const inset = phone ? await simulateSafeArea(page) : undefined;
  await field.blur();
  await page.evaluate(nextFrame);
  if (phone) {
    await page.waitForFunction(({ width, height }) => {
      const composer = [...document.querySelectorAll(".conv-main .composer")].find((element) => element.getClientRects().length > 0);
      const box = composer?.getBoundingClientRect();
      return box && [box.left, width - box.right, height - box.bottom].every((inset) => Math.abs(inset - 15) <= 1);
    }, viewport, { timeout: 800 });
  }
  const before = await bounds(composer);
  const menuBefore = phone ? await bounds(menu) : undefined;
  const checkGeometry = async (top: number | null, bottom: number) => {
    try {
      await page.waitForFunction(({ top, bottom, menuTop }) => {
        const shell = document.getElementById("app")!;
        const composer = [...document.querySelectorAll(".conv-main .composer")].find((element) => element.getClientRects().length > 0);
        const box = composer?.getBoundingClientRect();
        if (!box || Math.abs(box.bottom - bottom) > 1) return false;
        if (top === null) return !shell.hasAttribute("data-keyboard-open");
        const header = [...document.querySelectorAll(".phone-menu-button")].find((element) => element.getClientRects().length > 0)?.getBoundingClientRect();
        return shell.hasAttribute("data-keyboard-open") && Math.abs(shell.getBoundingClientRect().top - top) <= 1
          && header !== undefined && Math.abs(header.top - top - menuTop) <= 1 && header.bottom <= box.top;
      }, { top, bottom, menuTop: menuBefore?.y ?? 0 }, { timeout: 800 });
    } catch (error) {
      const state = await field.evaluate((element) => ({
        focused: element === document.activeElement,
        innerHeight: window.innerHeight,
        layoutHeight: document.documentElement.clientHeight,
        viewport: { height: visualViewport!.height, top: visualViewport!.offsetTop, scale: visualViewport!.scale },
        viewportStyle: document.getElementById("app")!.getAttribute("style"),
        origin: document.querySelector(".keyboard-viewport-origin")?.getBoundingClientRect().top,
        shellPadding: getComputedStyle(document.querySelector(".app")!).paddingBottom,
      }));
      throw new Error(`The header or composer missed the expected region (${JSON.stringify({ top, bottom, shell: await bounds(app), box: await bounds(composer), state })})`, { cause: error });
    }
  };
  const checkClosed = () => checkGeometry(null, before.y + before.height);
  const checkDocked = (offsetTop: number, height = keyboardHeight) => checkGeometry(offsetTop, height + offsetTop);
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
    await field.focus();
    await setVisualViewport(page, keyboardHeight - 320, keyboardHeight - 44, 1, "resize", keyboardHeight - 44);
    await checkDocked(0);
    const stream = await bounds(page.locator(".conv-main > .stream:visible").first());
    if (stream.y < 0 || stream.height <= 0) throw new Error("The conversation is outside the resized WebView");
    await setVisualViewport(page, viewport.height, keyboardHeight - 44);
    await checkDocked(0);
    await field.blur();
    await resetVisualViewport(page);
    await page.setViewportSize(viewport);
    await page.evaluate(nextFrame);
    await checkClosed();
    await page.evaluate(() => Object.defineProperty(navigator, "standalone", { configurable: true, value: true }));
    await setVisualViewport(page, viewport.height - 64, 0, 0.9999);
    await checkDocked(0, viewport.height - 64);
    await field.focus();
    await setVisualViewport(page, viewport.height - 24, 24);
    await checkClosed();
    await setVisualViewport(page, viewport.height, 0);
    await field.blur();
    await field.focus();
    await setVisualViewport(page, keyboardHeight + 60, 0);
    await checkDocked(0, keyboardHeight + 60);
    await setVisualViewport(page, keyboardHeight, 0, 0.9999, null);
    await checkDocked(0);
    await setVisualViewport(page, keyboardHeight, 0, 1, "scroll", 60);
    await checkDocked(0);
    await page.setViewportSize({ width: viewport.width, height: viewport.height + 60 });
    await page.evaluate(() => { document.body.style.transform = "translateY(-60px)"; });
    await setVisualViewport(page, keyboardHeight, 0, 1, "scroll", 0);
    await checkDocked(0);
    await page.evaluate(() => { document.body.style.transform = ""; });
    await page.setViewportSize(viewport);
    await setVisualViewport(page, viewport.height, 0, 1, null);
    await checkClosed();
    await field.blur();
    await field.focus();
    await setVisualViewport(page, keyboardHeight - 48, 28, 0.9999, null, 88);
    await checkDocked(28, keyboardHeight - 48);
    await page.waitForTimeout(1200);
    await setVisualViewport(page, keyboardHeight - 64, 28, 0.9999, null, 88);
    await page.waitForFunction((height) => document.getElementById("app")!.clientHeight === height, keyboardHeight - 64, { timeout: 1000 });
    await checkDocked(28, keyboardHeight - 64);
    await setVisualViewport(page, viewport.height, 0, 1, "resize");
    await checkClosed();
  } finally {
    await page.evaluate(() => {
      Reflect.deleteProperty(navigator, "standalone");
      document.body.style.transform = "";
      document.getElementById("keyboard-scroll-space")?.remove();
    });
    await resetVisualViewport(page);
    await page.setViewportSize(viewport);
    await field.blur();
    await inset?.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 0 } });
    await inset?.detach();
  }
}

async function checkComposerShape(page: Page, state: string): Promise<void> {
  await page.evaluate(async () => {
    const composer = document.querySelector(".conv-main form.composer")!;
    await Promise.all(composer.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)));
  });
  const problem = await page.evaluate(() => {
    const composer = document.querySelector(".conv-main form.composer")!;
    const style = getComputedStyle(composer);
    const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
    if (new Set(radii).size !== 1) return `unequal corners ${radii.join(" ")}`;
    const border = parseFloat(style.borderTopWidth);
    const outer = composer.getBoundingClientRect();
    const box = { left: outer.left + border, top: outer.top + border, right: outer.right - border, bottom: outer.bottom - border };
    const radius = Math.min(parseFloat(radii[0]!), outer.width / 2, outer.height / 2) - border;
    const buttons = [...composer.querySelectorAll(".composer-button, .composer-action")].filter((element) => element.getClientRects().length > 0);
    if (buttons.length < 2) return "missing composer buttons";
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      const r = Math.max(rect.width, rect.height) / 2;
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const cornerX = Math.min(Math.max(x, box.left + radius), box.right - radius);
      const cornerY = Math.min(Math.max(y, box.top + radius), box.bottom - radius);
      const reach = Math.hypot(x - cornerX, y - cornerY) + r;
      const inside = x - r >= box.left - 0.5 && x + r <= box.right + 0.5 && y - r >= box.top - 0.5 && y + r <= box.bottom + 0.5
        && (x === cornerX || y === cornerY ? true : reach <= radius + 0.5);
      if (!inside) return `${button.className} crosses the border ${JSON.stringify({ button: rect, composer: outer, radius: radii[0] })}`;
      const gaps = [y - r - box.top, box.bottom - y - r, button.classList.contains("composer-button") ? x - r - box.left : box.right - x - r];
      const last = y + r > box.bottom - radius;
      if (last && Math.abs(gaps[1]! - gaps[2]!) > 1) return `${button.className} has uneven padding ${gaps.map((gap) => gap.toFixed(1)).join(" ")}`;
    }
    return null;
  });
  if (problem !== null) throw new Error(`The phone composer shape failed with ${state}: ${problem}`);
}

export async function checkComposerButtonsInside(page: Page): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const original = page.viewportSize()!;
  const draft = await field.inputValue();
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 420, height: 912 }]) {
      await page.setViewportSize(viewport);
      for (const [lines, text] of [[1, "One line"], [3, "First line\nSecond line\nThird line"]] as const) {
        await field.fill(text);
        await field.blur();
        await page.waitForFunction((multiline) => document.querySelector(".conv-main form.composer")!.hasAttribute("data-multiline") === multiline, lines > 1);
        const label = `${lines} line${lines > 1 ? "s" : ""} at ${viewport.width}x${viewport.height}`;
        await checkComposerShape(page, `${label}, keyboard closed`);
        await field.focus();
        await setVisualViewport(page, viewport.height - 320, 0, 0.9999);
        await page.waitForFunction(() => document.getElementById("app")!.hasAttribute("data-keyboard-open"));
        await checkComposerShape(page, `${label}, keyboard open`);
        await field.blur();
        await resetVisualViewport(page);
        await page.waitForFunction(() => !document.getElementById("app")!.hasAttribute("data-keyboard-open"));
      }
    }
  } finally {
    await resetVisualViewport(page);
    await page.setViewportSize(original);
    await field.fill(draft);
    await field.blur();
  }
}

export async function showSimulatedKeyboard(page: Page): Promise<void> {
  const field = page.locator(fieldSelector).first();
  const fullHeight = page.viewportSize()!.height;
  const keyboardHeight = 320;
  const visibleHeight = fullHeight - keyboardHeight;
  await field.fill("Keyboard layout check");
  await simulateSafeArea(page);
  await setVisualViewport(page, visibleHeight + 60, 0, 0.9999);
  await setVisualViewport(page, fullHeight, 0);
  await page.evaluate(() => { document.body.style.transform = "translateY(-60px)"; });
  await setVisualViewport(page, visibleHeight, 0, 0.9999, "resize", 0);
  await page.evaluate((top) => {
    const keyboard = document.createElement("div");
    keyboard.textContent = "Simulated keyboard area";
    keyboard.style.cssText = `position: fixed; inset: ${top}px 0 0; z-index: 99999; display: grid; place-items: center; border-top: 1px solid #a3a3a3; background: #e6e7eb; color: #4c4d54; font: 14px system-ui;`;
    document.documentElement.append(keyboard);
  }, visibleHeight);
  await page.waitForTimeout(1150);
}
