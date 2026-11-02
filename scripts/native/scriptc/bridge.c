/* A static FFI boundary, deliberately independent of Bun and dynamic loading. */
double yore_scriptc_check_drag(double snapped, double offset, double eased) {
  return snapped == 24.0 && offset == -0.25 && eased == 23.75 ? 1.0 : 0.0;
}
