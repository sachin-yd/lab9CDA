import { createExtensionApp } from "@adobe/aio-commerce-lib-admin-ui/web";
import "@react-spectrum/s2/page.css";

import config from "#app.commerce.config";
import { DeliveryHistory } from "#web/delivery-history.tsx";

createExtensionApp({
  routes: [{ path: "/delivery-history", element: <DeliveryHistory /> }],
  metadata: {
    extensionId: config.metadata.id,
  },
});
