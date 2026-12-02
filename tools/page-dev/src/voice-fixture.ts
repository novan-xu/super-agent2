import type { Page } from "playwright";

export async function prepareVoiceFixture(page: Page): Promise<void> {
  const id = "a2b1c034-5a67-4890-8123-c4567890d012";
  await page.route("**/api/settings", async (route) => {
    const response = await route.fetch();
    const settings = await response.json();
    if (settings.features !== undefined) settings.features.enabled.push("voice");
    await route.fulfill({ response, json: settings });
  });
  await page.routeWebSocket("**/ws", (route) => {
    const hub = route.connectToServer();
    hub.onMessage((message) => {
      if (typeof message === "string") {
        const frame = JSON.parse(message);
        if (frame.type === "settings" && frame.settings.features !== undefined) {
          frame.settings.features.enabled.push("voice");
          route.send(JSON.stringify(frame));
          return;
        }
      }
      route.send(message);
    });
  });
  await page.route("**/api/voice", (route) => route.fulfill({ json: { enabled: true } }));
  await page.route("**/api/voice/session", (route) => route.fulfill({ json: { id, sdp: "layout-answer" } }));
  await page.route(`**/api/voice/${id}/tool`, (route) => route.fulfill({ json: {
    output: "Ready for review",
    proposal: { id, summary: "把本周温室巡检记录整理成一条待办，并附上最近的养护笔记。" },
  } }));
  await page.route(`**/api/voice/${id}/end`, (route) => route.fulfill({ json: { closed: true } }));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    class FixtureChannel extends EventTarget {
      readonly readyState = "open";
      send() {}
      close() {}
      receive(value: unknown) {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
      }
    }
    class FixturePeer extends EventTarget {
      readonly iceGatheringState = "complete";
      readonly localDescription = { sdp: "layout-offer" };
      readonly channel = new FixtureChannel();
      createDataChannel() { return this.channel; }
      async createOffer() { return this.localDescription; }
      async setLocalDescription() {}
      close() {}
      async setRemoteDescription() {
        this.channel.receive({ type: "session.started" });
        this.channel.receive({ type: "session.input_transcript.delta", event_id: "owner", start_ms: 0, delta: "帮我整理一下本周的温室巡检记录。" });
        this.channel.receive({ type: "session.output_transcript.delta", event_id: "assistant", start_ms: 1200, delta: "我会把巡检记录汇总成一条待办，附上最近的养护笔记。" });
        for (const event of [
          { type: "response.created", response: { id: "layout-response" } },
          { type: "response.output_item.done", item: { type: "function_call", call_id: "layout-call", name: "propose_message", arguments: "{}" } },
          { type: "response.completed", response: { id: "layout-response" } },
        ]) this.channel.receive({ type: "response.event", delegation_id: "layout-voice", event });
      }
    }
    Object.defineProperty(window, "RTCPeerConnection", { configurable: true, value: FixturePeer });
  });
}
