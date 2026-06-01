// Per-window emotion instances. createInstance({ container: shadowRoot })
// builds a cache+sheet bound to that shadow root so hashed classes land
// INSIDE the shadow, not document.head.
//
// NOTE: @emotion/css/create-instance exports createInstance as its DEFAULT
// export (there is no named `createInstance`), so re-export the default.
export { default as createInstance } from "@emotion/css/create-instance";
