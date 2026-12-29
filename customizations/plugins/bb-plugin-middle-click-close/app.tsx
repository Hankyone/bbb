import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { handleMiddleClickOnTab } from "./lib/tab-close";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "middle-click-close-tabs",
    mount({ signal }) {
      const onMouseDown = (event: MouseEvent) => {
        handleMiddleClickOnTab(event);
      };
      const onAuxClick = (event: MouseEvent) => {
        handleMiddleClickOnTab(event);
      };

      document.addEventListener("mousedown", onMouseDown, {
        capture: true,
        signal,
      });
      document.addEventListener("auxclick", onAuxClick, {
        capture: true,
        signal,
      });
    },
  });
});
