// No generation, customer data, balances, raw responses or secrets in deployment logs.
import { checkJcsdo, jcsdoConfig } from "../src/lib/server/jcsdo.server";

const config = jcsdoConfig();
if (!config) {
  console.log("Editor image recovery: disabled or missing configuration");
} else {
  checkJcsdo(config)
    .then((status) => console.log("Editor image recovery: " + status))
    .catch(() => console.log("Editor image recovery: check unavailable"));
}
