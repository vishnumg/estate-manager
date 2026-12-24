// Shows alerts while the app is closed. It keeps nothing, so the app itself always comes from the computer.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let news = {};
  try {
    news = event.data.json();
  } catch {
    // Without words, it still says that something is there.
  }
  event.waitUntil(
    self.registration.showNotification(news.title || "Estate Manager", {
      body: news.body || "",
      tag: news.id,
      icon: "/icon-192.png",
      data: { to: news.to || "/inbox" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { to } = event.notification.data;
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!open) return self.clients.openWindow(to);
      open.postMessage({ to });
      return open.focus();
    })(),
  );
});
