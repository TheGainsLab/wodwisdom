/**
 * chat-preview — the chat function under a second name, for testing a change
 * to the chat BEFORE members get it.
 *
 * It is the chat's own code, imported whole: nothing is copied here. Deploying
 * this function puts the code in this checkout behind /functions/v1/chat-preview
 * and leaves the live chat (/functions/v1/chat) as it is. The dry run reaches
 * it with { step: "chat", preview: true } (metcon-dry-run), which saves nothing.
 *
 * The app never calls this name. A signed-in member who called it by hand
 * would get the same chat, with the same checks, as the live one.
 */
import "../chat/index.ts";
