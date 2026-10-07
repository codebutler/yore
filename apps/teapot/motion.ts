/** Turntable and orbit policy shared by both rendering hosts. */
export class TeapotMotion {
  spin = 0;
  yaw = 0;
  pitch = 0.35;
  #lastFrame = 0;

  resetTime(now: number): void {
    this.#lastFrame = now;
  }

  advance(now: number, running: boolean): void {
    const dt = Math.min(0.1, (now - this.#lastFrame) / 1000);
    this.#lastFrame = now;
    if (running) this.spin += dt * 0.6;
  }

  orbit(dx: number, dy: number): void {
    this.yaw += dx * 0.01;
    this.pitch = Math.max(-1.2, Math.min(1.4, this.pitch + dy * 0.01));
  }
}
