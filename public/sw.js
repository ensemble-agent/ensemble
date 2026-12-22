// Only handles notifications; deliberately no fetch handler or caching.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const conversationId = event.notification.data?.conversationId;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const client = windows[0];
      if (!client) return self.clients.openWindow('/');
      client.postMessage({ type: 'ensemble:open-chat', conversationId });
      return client.focus();
    })
  );
});
