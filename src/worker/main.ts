/** The parser worker's script: `npm run worker` bundles this and what it imports into `script.ts`. */

import type { ToWorker } from "./protocol.ts";
import { serve } from "./serve.ts";

const receive = serve((message) => postMessage(message));
onmessage = (event: MessageEvent<ToWorker>) => receive(event.data);
