self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("notificationclick", (event) => {
  const action = event.action || "focus";
  if (action !== "prev" && action !== "toggle" && action !== "next") {
    event.notification.close();
  }

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const client = clients[0];
      if (!client) {
        return self.clients.openWindow ? self.clients.openWindow("/") : undefined;
      }
      if (action === "focus") {
        return client.focus ? client.focus() : undefined;
      }
      client.postMessage({ type: "aetheramp-media-action", action });
      return undefined;
    }),
  );
});
