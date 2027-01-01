// Where packaged component code runs: a QuickJS interpreter in WebAssembly, in a worker the page
// can kill. That code never meets this file's globals; it only gets and gives JSON.
import { answer, createInterpreter, type SandboxCall } from "@matter/runtime";

const interpreter = createInterpreter();
self.onmessage = async (e: MessageEvent<SandboxCall>) => self.postMessage(await answer(interpreter, e.data));
