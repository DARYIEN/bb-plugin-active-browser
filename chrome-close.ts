// Ask Chrome to persist state and exit before the process supervisor's fallback.
// This command never exports authentication state or reads the profile.
export async function closeChrome(endpoint: string, timeoutMs = 5000): Promise<void> {
  await new Promise<void>((resolve) => {
    const socket = new WebSocket(endpoint);
    let finished = false;
    const timer = setTimeout(finish, timeoutMs);
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.removeEventListener("open", send);
      socket.removeEventListener("message", finish);
      socket.removeEventListener("error", finish);
      socket.removeEventListener("close", finish);
      socket.close();
      resolve();
    }
    function send() { socket.send(JSON.stringify({ id: 1, method: "Browser.close" })); }
    socket.addEventListener("open", send, { once: true });
    socket.addEventListener("message", finish, { once: true });
    socket.addEventListener("error", finish, { once: true });
    socket.addEventListener("close", finish, { once: true });
  });
}
