// What this browser remembers about capsules. Nothing here is a cookie: it never travels with a request.

/**
 * sessionStorage key (this tab only) of the capsule just sealed here, with its shown-once admin token. What is kept
 * is the API's answer: the link, the token and the ciphertext. The message itself is not in it and is not stored.
 */
export const CREATED_CAPSULE_KEY = 'ab-created-capsule';
