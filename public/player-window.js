// Runs in the media player's own window. An add-on takes messages only from the window around it,
// and a message counts as sent by the window whose script sends it (AddonPage in addons.svelte.ts).
window.mumh5Post = (target, message, origin) => target.postMessage(message, origin);
