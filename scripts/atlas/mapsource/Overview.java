// Run against the unlocked product overview only, with mkgmap r4924.
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import uk.me.parabola.imgfmt.app.Coord;
import uk.me.parabola.imgfmt.app.map.MapReader;
import uk.me.parabola.imgfmt.app.trergn.Polygon;
import uk.me.parabola.imgfmt.app.trergn.Polyline;
import uk.me.parabola.imgfmt.app.trergn.Subdivision;

class Overview {
    record Control(String name, Coord location) {}

    static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }

    static void checkCoords(Coord point) {
        check(Math.abs((long) point.getLatitude()) <= (1 << 22)
            && Math.abs((long) point.getLongitude()) <= (1 << 23), "coordinate outside Earth");
    }

    static List<Control> readControls(String path) throws Exception {
        return Files.readAllLines(Path.of(path)).stream().map(line -> {
            var fields = line.split("\t");
            return new Control(fields[0], new Coord(Double.parseDouble(fields[1]), Double.parseDouble(fields[2])));
        }).toList();
    }

    static void checkFreeways(List<Polyline> lines, List<Control> controls) {
        int within = 0;
        for (var control : controls) {
            var sample = control.location();
            double best = Double.POSITIVE_INFINITY;
            for (var line : lines) {
                if (line.getType() != 1) continue;
                var vertices = line.getPoints();
                for (int i = 1; i < vertices.size(); i++) {
                    var a = vertices.get(i - 1);
                    var b = vertices.get(i);
                    // Skip segments outside a one-degree window around the control.
                    int margin = (1 << 24) / 360;
                    if (sample.getLatitude() < Math.min(a.getLatitude(), b.getLatitude()) - margin
                        || sample.getLatitude() > Math.max(a.getLatitude(), b.getLatitude()) + margin
                        || sample.getLongitude() < Math.min(a.getLongitude(), b.getLongitude()) - margin
                        || sample.getLongitude() > Math.max(a.getLongitude(), b.getLongitude()) + margin) continue;
                    best = Math.min(best, sample.shortestDistToLineSegment(a, b));
                }
            }
            System.out.printf(Locale.ROOT, "%s %.0f m%n", control.name(), best);
            check(Double.isFinite(best), "no decoded freeway in search window");
            if (best < 1000) within++;
        }
        System.out.printf("Freeway samples within 1 km: %d/%d%n", within, controls.size());
    }

    public static void main(String[] args) throws Exception {
        check(args.length == 3, "expected overview IMG, city TSV and freeway TSV");
        var controls = readControls(args[1]);
        var freeways = readControls(args[2]);
        check(!freeways.isEmpty(), "empty freeway sample");
        check(!controls.isEmpty(), "empty control sample");
        var distances = new HashMap<Control, Double>();
        try (var reader = new MapReader(args[0])) {
            int subdivisions = 0;
            for (var zoom : reader.getLevels()) {
                int level = zoom.getLevel();
                var points = reader.pointsForLevel(level, false);
                var lines = reader.linesForLevel(level);
                var polygons = reader.shapesForLevel(level, false);
                var types = new HashMap<Subdivision, Integer>();
                for (var point : points) {
                    checkCoords(point.getLocation());
                    types.merge(point.getSubdiv(), 1, (a, b) -> a | b);
                    if (level != 2) continue;
                    for (var control : controls) {
                        if (control.name().equalsIgnoreCase(point.getLabel().getText()))
                            distances.merge(control, point.getLocation().distance(control.location()), Math::min);
                    }
                }
                for (var group : List.of(lines, polygons)) {
                    for (var shape : group) {
                        boolean polygon = shape instanceof Polygon;
                        types.merge(shape.getSubdiv(), polygon ? 4 : 2, (a, b) -> a | b);
                        check(!shape.getPoints().isEmpty(), "empty path");
                        for (var vertex : shape.getPoints()) checkCoords(vertex);
                    }
                }
                if (level == 2) {
                    checkFreeways(lines, freeways);
                    var roads = lines.stream().filter(l -> l.getType() >= 1 && l.getType() <= 12).toList();
                    long named = roads.stream().filter(l -> !l.getLabel().getText().isBlank()).count();
                    System.out.printf("level 2 road lines %d, direct nonblank labels %d%n", roads.size(), named);
                }
                int count = 0;
                for (var it = zoom.subdivIterator(); it.hasNext();) {
                    var sub = it.next();
                    int mask = (sub.hasPoints() || sub.hasIndPoints() ? 1 : 0)
                             | (sub.hasPolylines() ? 2 : 0) | (sub.hasPolygons() ? 4 : 0);
                    int decoded = types.getOrDefault(sub, 0);
                    check(mask == decoded, "RGN/TRE feature mask mismatch at " + sub.getNumber());
                    types.remove(sub);
                    count++;
                }
                check(types.isEmpty(), "unknown subdivision");
                subdivisions += count;
                System.out.printf("%d %d %d %d %d%n", level, count, points.size(), lines.size(), polygons.size());
            }
            check(subdivisions > 0, "empty overview");
        }
        for (var control : controls) {
            double distance = distances.getOrDefault(control, Double.POSITIVE_INFINITY);
            System.out.printf(Locale.ROOT, "%s %.2f km%n", control.name(), distance / 1000);
            check(distance < 15000, "named city outside 15 km tolerance");
        }
    }
}
