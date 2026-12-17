/**
 * opencode-session-navigator — server part.
 *
 * The server part only carries the plugin id and empty setup; every feature
 * lives in the desktop GUI part (`./gui-experimental`, src/gui.tsx), which
 * reads the current session's messages from the desktop's own synced data.
 */
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "session-navigator",
  setup() {
    // No server-side behavior.
  },
})
