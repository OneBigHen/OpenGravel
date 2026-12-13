package com.opengravel.gh;

import com.graphhopper.routing.ev.*;
import com.graphhopper.routing.util.EncodingManager;
import com.graphhopper.storage.BaseGraph;
import com.graphhopper.storage.DAType;
import com.graphhopper.storage.GHDirectory;
import com.graphhopper.storage.StorableProperties;
import com.graphhopper.util.EdgeIteratorState;
import com.graphhopper.util.FetchMode;
import com.graphhopper.util.PointList;

import java.io.BufferedWriter;
import java.io.FileWriter;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

/**
 * Read-only prize index of a built v2 graph (src/application/roads/prize-index.ts reads it).
 *
 * Per grid cell of 0.01 x 0.013 degrees: every usable road, roads with a mapped dirt surface
 * (an unknown surface is never dirt; grade 3-5 tracks are kept apart as rough), bend metres from
 * og_curve on roads that can earn bends, busy roads (motorway, trunk, primary, links, city), and
 * two anchors on the loop-safe core: the cell's longest mapped dirt road and its bendiest quiet road.
 * The planner uses it only to choose which ways a Curvy or Dirt loop heads; GraphHopper still routes.
 *
 * Run it with build-prize-index.sh on the PC (WSL), never on docker-stable.
 */
public final class PrizeIndex {
    static final double CELL_LAT = 0.01, CELL_LON = 0.013;
    static final double FULL_SHARE = 0.20;

    static final class Cell {
        double roadM, dirtM, roughDirtM, bendM, busyM, throughM, streetThroughM;
        // dirt anchor (through, explicit dirt, grade <= 2), curvy anchor (through, earning, og_curve > 0)
        double dScore = -1, dLat, dLon, dBrg; long dWay;
        double cScore = -1, cLat, cLon, cBrg, cCurve; long cWay; boolean cStreet;
    }

    static int find(int[] parent, int v) {
        while (parent[v] != v) { parent[v] = parent[parent[v]]; v = parent[v]; }
        return v;
    }

    public static void main(String[] args) throws Exception {
        GHDirectory dir = new GHDirectory(args[0], DAType.RAM_STORE);
        StorableProperties props = new StorableProperties(dir);
        if (!props.loadExisting()) throw new IllegalStateException("no graph at " + args[0]);
        EncodingManager em = EncodingManager.fromProperties(props);
        BaseGraph graph = new BaseGraph.Builder(em).setDir(dir).build();
        if (!graph.loadExisting()) throw new IllegalStateException("cannot load graph");

        BooleanEncodedValue accessEnc = em.getBooleanEncodedValue(VehicleAccess.key("car"));
        EnumEncodedValue<RoadAccess> raEnc = em.getEnumEncodedValue(RoadAccess.KEY, RoadAccess.class);
        EnumEncodedValue<RoadClass> rcEnc = em.getEnumEncodedValue(RoadClass.KEY, RoadClass.class);
        BooleanEncodedValue linkEnc = em.getBooleanEncodedValue(RoadClassLink.KEY);
        BooleanEncodedValue roundaboutEnc = em.getBooleanEncodedValue(Roundabout.KEY);
        EnumEncodedValue<Surface> surfaceEnc = em.getEnumEncodedValue(Surface.KEY, Surface.class);
        EnumEncodedValue<TrackType> trackEnc = em.getEnumEncodedValue(TrackType.KEY, TrackType.class);
        EnumEncodedValue<UrbanDensity> udEnc = em.getEnumEncodedValue(UrbanDensity.KEY, UrbanDensity.class);
        DecimalEncodedValue curveEnc = em.getDecimalEncodedValue(OgCurveField.KEY);
        BooleanEncodedValue throughEnc = em.getBooleanEncodedValue(OgThroughPass.KEY);
        BooleanEncodedValue streetEnc = em.getBooleanEncodedValue(OgThroughPass.STREET_KEY);
        IntEncodedValue wayEnc = em.getIntEncodedValue(OSMWayID.KEY);

        // Sorted, so the same graph always writes the same file (and the same sha256).
        Map<Long, Cell> cells = new TreeMap<>();
        int n = graph.getEdges();
        // The loop-safe core: the largest part left when every bridge is removed. A loop that visits
        // a point outside it must cross some bridge twice, which is a retrace (a dead-end spur).
        OgThroughPass.Inputs in = OgThroughPass.inputs(graph, em);
        OgThroughFlags.Analysis an = OgThroughFlags.analyze(graph.getNodes(), in.from, in.to, in.meters, in.usableOnce);
        int[] parent = new int[graph.getNodes()];
        for (int v = 0; v < parent.length; v++) parent[v] = v;
        for (int e = 0; e < n; e++) {
            if (!in.usableOnce[e] || an.bridge[e] || in.from[e] == in.to[e]) continue;
            int a = find(parent, in.from[e]), b = find(parent, in.to[e]);
            if (a != b) parent[a] = b;
        }
        double[] compM = new double[parent.length];
        for (int e = 0; e < n; e++) if (in.usableOnce[e] && !an.bridge[e]) compM[find(parent, in.from[e])] += in.meters[e];
        int main = 0;
        for (int v = 0; v < compM.length; v++) if (compM[v] > compM[main]) main = v;
        System.out.println("core part " + Math.round(compM[main] / 1000) + " km");
        boolean[] core = new boolean[n];
        for (int e = 0; e < n; e++) { int o = in.alias[e]; core[e] = in.usableOnce[o] && !an.bridge[o] && find(parent, in.from[o]) == main; }
        long dirtEdges = 0, bendEdges = 0;
        for (int e = 0; e < n; e++) {
            EdgeIteratorState s = graph.getEdgeIteratorState(e, Integer.MIN_VALUE);
            boolean usable = (s.get(accessEnc) || s.getReverse(accessEnc)) && s.get(raEnc) != RoadAccess.PRIVATE && s.get(raEnc) != RoadAccess.NO;
            if (!usable) continue;
            PointList pl = s.fetchWayGeometry(FetchMode.ALL);
            int size = pl.size();
            if (size < 2) continue;
            double len = 0;
            double[] cum = new double[size];
            for (int i = 1; i < size; i++) { len += OgBendMath.haversine(pl.getLat(i - 1), pl.getLon(i - 1), pl.getLat(i), pl.getLon(i)); cum[i] = len; }
            if (len <= 0) continue;
            // midpoint and its bearing
            int k = 1; while (k < size - 1 && cum[k] < len / 2) k++;
            double t = cum[k] - cum[k - 1] > 0 ? (len / 2 - cum[k - 1]) / (cum[k] - cum[k - 1]) : 0;
            double mLat = pl.getLat(k - 1) + (pl.getLat(k) - pl.getLat(k - 1)) * t;
            double mLon = pl.getLon(k - 1) + (pl.getLon(k) - pl.getLon(k - 1)) * t;
            double brg = OgBendMath.bearing(pl.getLat(k - 1), pl.getLon(k - 1), pl.getLat(k), pl.getLon(k)) * 180 / Math.PI;
            if (brg < 0) brg += 360;

            RoadClass rc = s.get(rcEnc);
            UrbanDensity ud = s.get(udEnc);
            Surface surface = s.get(surfaceEnc);
            TrackType track = s.get(trackEnc);
            boolean explicitDirt = surface == Surface.UNPAVED || surface == Surface.COMPACTED || surface == Surface.FINE_GRAVEL
                    || surface == Surface.GRAVEL || surface == Surface.GROUND || surface == Surface.DIRT;
            boolean rough = track == TrackType.GRADE3 || track == TrackType.GRADE4 || track == TrackType.GRADE5;
            boolean busy = rc == RoadClass.MOTORWAY || rc == RoadClass.TRUNK || rc == RoadClass.PRIMARY || s.get(linkEnc) || ud == UrbanDensity.CITY;
            boolean through = core[e];
            boolean street = s.get(streetEnc);
            double curve = s.get(curveEnc);
            boolean earns = OgBendMath.earns(rc.name(), ud.name(), s.get(linkEnc), s.get(roundaboutEnc));

            long key = ((long) Math.floor(mLat / CELL_LAT) + 100000L) * 1000000L + ((long) Math.floor(mLon / CELL_LON) + 100000L);
            Cell c = cells.computeIfAbsent(key, x -> new Cell());
            c.roadM += len;
            if (busy) c.busyM += len;
            if (through) c.throughM += len;
            if (street) c.streetThroughM += len;
            if (explicitDirt && track != TrackType.GRADE5) {
                if (rough) c.roughDirtM += len; else c.dirtM += len;
                dirtEdges++;
                if (through && !rough) {
                    double score = Math.min(len, 1500);
                    if (score > c.dScore) { c.dScore = score; c.dLat = mLat; c.dLon = mLon; c.dBrg = brg; c.dWay = s.get(wayEnc); }
                }
            }
            if (earns && curve > 0) {
                double bend = curve * FULL_SHARE * len;
                c.bendM += bend;
                bendEdges++;
                if (through && !busy) {
                    double score = curve * Math.min(len, 600);
                    if (score > c.cScore) { c.cScore = score; c.cLat = mLat; c.cLon = mLon; c.cBrg = brg; c.cCurve = curve; c.cWay = s.get(wayEnc); c.cStreet = street; }
                }
            }
        }
        try (BufferedWriter w = new BufferedWriter(new FileWriter(args[1]))) {
            w.write("# cellLat=" + CELL_LAT + " cellLon=" + CELL_LON + " edges=" + n + " dirtEdges=" + dirtEdges + " bendEdges=" + bendEdges + "\n");
            w.write("i\tj\troadM\tdirtM\troughDirtM\tbendM\tbusyM\tthroughM\tstreetThroughM\tdLat\tdLon\tdBrg\tdLen\tcLat\tcLon\tcBrg\tcCurve\tcStreet\n");
            for (Map.Entry<Long, Cell> en : cells.entrySet()) {
                long key = en.getKey();
                long i = key / 1000000L - 100000L;
                long jj = key % 1000000L - 100000L;
                Cell c = en.getValue();
                w.write(String.format(Locale.ROOT, "%d\t%d\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%s\t%s\n",
                        i, jj, c.roadM, c.dirtM, c.roughDirtM, c.bendM, c.busyM, c.throughM, c.streetThroughM,
                        c.dScore < 0 ? "\t\t\t" : String.format(Locale.ROOT, "%.6f\t%.6f\t%.0f\t%.0f", c.dLat, c.dLon, c.dBrg, c.dScore),
                        c.cScore < 0 ? "\t\t\t\t" : String.format(Locale.ROOT, "%.6f\t%.6f\t%.0f\t%.3f\t%d", c.cLat, c.cLon, c.cBrg, c.cCurve, c.cStreet ? 1 : 0)));
            }
        }
        System.out.println("cells " + cells.size() + " dirtEdges " + dirtEdges + " bendEdges " + bendEdges);
    }
}
