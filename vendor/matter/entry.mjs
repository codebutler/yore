// Re-export surface for apps/snow. matter-js ships a UMD build; bundling it
// as an ES module lets Snow import it on every host (the native desktop has
// no index.html to load a script global from).
import Matter from "matter-js";
export default Matter;
