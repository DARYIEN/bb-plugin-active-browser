import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./contracts.js";
import { ProfilePanel } from "./panel.js";

function Profiles() {
  const rpc = useRpc<typeof rpcContract>();
  return (
    <ProfilePanel
      load={() => rpc.call("profiles", {})}
      move={(input) => rpc.call("move", input)}
      login={(hostId, profile) => rpc.call("login", { hostId, profile })}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "profiles", component: Profiles });
});
