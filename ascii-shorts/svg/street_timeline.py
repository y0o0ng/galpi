"""The schedule of the lane's 24 s loop: who walks when, where the office worker stops, when the lamps come on, how the day turns.
The scene file (svg/plan_street.py) opens with a block of calls on a Timeline (the code the panel shows); everything the scene
needs at time t is asked from it, so a frame is a function of t alone and t = 24 equals t = 0.

    tl = Timeline(seconds=24.0, fps=24)
    tl.gust(at=0.0, strength=0.8)                      # a stream of petals; it lives from at-1 to at+2 s, wrapped round the seam
    w = tl.walker("office")                             # "student" | "office" (see walker.PEOPLE)
    w.cross(at=12.2, start_x=1000, end_x=-120)         # steps out of hiding at start_x at `at`, walks to end_x (screen x of the hips)
    w.stop(x=590, hold=1.8)                             # slows down over 1 s, stands for `hold` s, then speeds up again
    w.look_up(at=14.9, until=16.2)                      # head back while standing
    w.petals_land(at=15.2, n=3)                         # petals come down onto the shoulders
    tl.daylight.fade(to="night", start=6.5, end=10.5)   # also "day"; the loop must end in the state it began
    tl.lamp.on(at=8.5)  tl.lamp.off(at=20.5)           # likewise tl.windows, tl.vending

    tl.L(t)            0 (night) .. 1 (day), the one big change; tl.dusk(t), tl.dawn(t): 0..1 bumps in the middle of a fade to night / to day
    tl.switch_value("lamp", t)   0..1 how far a light is on (a short ramp; the lamp stutters once as it comes on)
    tl.wind_gusts          [(at, strength)]
    w.state(t)         dict(visible, x, c, settle, look, standing): screen x of the hips, walking cycles, the stop (0..1), the look-up
    w.kicks()          [(t, c_event, foot)] the instants a foot leaves the ground (toe-off), with the exact cycle
    tl.events()        the events of the loop for the code panel and the sound (frames, 0-based)

Everything is periodic with `seconds`. Walking is 1 cycle (two steps) per second, 1.2 m per cycle: `px_per_cycle` = 1.2 m x px per metre.
The stop uses the cycle phase 0.3 (walker.SETTLE_PHASE): there the near foot is flat on the ground and the far foot swings by, so
the foot that stays does not slide while the other comes down beside it.
"""
import math

import walker as _walker

SETTLE_C = 0.3          # cycle phase of the stop
SETTLE_RAMP_UP = 0.2    # cycles over which the far foot comes down (arrival: c from n+0.1 to n+0.3)
SETTLE_RAMP_DOWN = 0.16  # and goes up again (departure: c from n+0.3 to n+0.46; the far foot lands at n+0.5)


def smooth(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


class Daylight:
    """The day curve: segments [(start, end, to)], to in {"day", "night"}; L is 1 before the first fade if the loop is at "day" at its start."""
    def __init__(self, seconds):
        self.seconds, self.segs, self.holds = seconds, [], []

    def fade(self, to, start, end):
        assert to in ("day", "night") and end > start
        self.segs.append((start, end, to))
        self.segs.sort()
        return self

    def hold(self, state, start, end):
        self.holds.append((state, start, end))
        return self

    def L(self, t):
        t = t % self.seconds
        v = 1.0 if (not self.segs or self.segs[-1][2] == "day") else 0.0      # the state the loop starts in is the state it ends in
        for s, e, to in self.segs:
            if t >= e:
                v = 1.0 if to == "day" else 0.0
            elif t >= s:
                u = smooth((t - s) / (e - s))
                return v + ((1.0 if to == "day" else 0.0) - v) * u
            else:
                break
        return v

    def _bump(self, t, to):
        t = t % self.seconds
        for s, e, d in self.segs:
            if d == to and s <= t < e:
                return math.sin(math.pi * (t - s) / (e - s))
        return 0.0

    def dusk(self, t):
        return self._bump(t, "night")

    def dawn(self, t):
        return self._bump(t, "day")


class Switch:
    """A light that is on from `on` to `off` (wrapped). Ramps over `ramp` s; the lamp stutters once as it comes on."""
    def __init__(self, seconds, ramp=0.6, stutter=False):
        self.seconds, self.ramp, self.stutter, self.ev = seconds, ramp, stutter, []

    def on(self, at):
        self.ev.append((at, 1))
        return self

    def off(self, at):
        self.ev.append((at, 0))
        return self

    dim = off

    def value(self, t):
        if not self.ev:
            return 0.0
        ev = sorted(self.ev)
        t = t % self.seconds
        at, st = max(((a, s) for a, s in ev if a <= t), default=(ev[-1][0] - self.seconds, ev[-1][1]))
        tau = t - at
        u = smooth(tau / self.ramp)
        v = u if st else 1.0 - u
        if st and self.stutter and 0 <= tau < 0.9:           # the relay clicks, the lamp flickers once or twice before it holds
            v *= 1.0 - 0.65 * math.exp(-((tau - 0.20) / 0.035) ** 2) - 0.35 * math.exp(-((tau - 0.42) / 0.03) ** 2)
        return v


class Walk:
    """One person's way across the lane (see the module docstring). Positions are screen pixels of the hips on the walkers' line."""
    def __init__(self, tl, name, px_per_m=183.0, stride=_walker.STRIDE, speed=1.0, lane=None):
        self.tl, self.name, self.seconds = tl, name, tl.seconds
        self.lane = lane                          # street_lane.Lane: walk along the lane's ground line in its perspective
        self.stride = stride
        self.P = px_per_m * stride                # screen px per cycle (without a lane)
        self.speed = speed                        # cycles per second
        self.t0 = None
        self.stop_x = None
        self.looks = []
        self.lands = []

    def cross(self, at, start_x=1000.0, end_x=-120.0, speed=None):
        self.t0, self.x0, self.end_x = at, float(start_x), float(end_x)
        if speed:
            self.speed = speed
        return self

    def stop(self, x, hold, decel=1.0, accel=1.0):
        self.stop_x, self.hold, self.decel, self.accel = float(x), hold, decel, accel
        self.n_stop = 10                          # whole cycles added so that c stays positive: only the phase matters
        self.c_stop = self.n_stop + SETTLE_C
        v = self.speed
        self.c_arrive = self.c_stop - 0.5 * v * decel                          # the cycle where the slowing starts
        xa = self._x(self.c_arrive)                                             # its screen x
        self.c_start = self.c_arrive - self._dist(self.x0, xa) / self.stride    # walking from start_x to there at constant speed
        self.tA = self.t0 + (self.c_arrive - self.c_start) / v                  # slowing starts
        self.tS = self.tA + decel                                               # standing starts
        self.tD = self.tS + hold                                                # speeding up starts
        self.tE = self.tD + accel
        return self

    def look_up(self, at, until, rise=0.5, fall=0.5):
        self.looks.append((at, until, rise, fall))
        return self

    def petals_land(self, at, n=3, leave=None):
        """n petals fall onto the shoulders; they land by `at` and stay until the person walks off (`leave`, default the start of the speeding up)."""
        self.lands.append((at, n, leave))
        return self

    # ---- the motion
    def _c(self, t):
        v = self.speed
        if self.stop_x is None:
            return v * (t - self.t0)
        if t <= self.tA:
            return self.c_start + v * (t - self.t0)
        if t <= self.tS:
            tau = (t - self.tA) / self.decel
            return self.c_arrive + v * self.decel * (tau / 2 + math.sin(math.pi * tau) / (2 * math.pi))
        if t <= self.tD:
            return self.c_stop
        if t <= self.tE:
            tau = (t - self.tD) / self.accel
            return self.c_stop + v * self.accel * (tau / 2 - math.sin(math.pi * tau) / (2 * math.pi))
        return self.c_stop + v * self.accel / 2 + v * (t - self.tE)

    def _dist(self, xa, xb):
        """Metres on the ground from screen x xa to xb (xb nearer the camera / further left)."""
        return self.lane.z(xb) - self.lane.z(xa) if self.lane else (xa - xb) / self.P * self.stride

    def _x(self, c):
        """Screen x of the hips at cycle c: the path is straight on the screen, or along the lane in perspective."""
        if self.lane:
            if self.stop_x is None:
                return self.lane.x(self.lane.z(self.x0) + self.stride * c)
            return self.lane.x(self.lane.z(self.stop_x) + self.stride * (c - self.c_stop))
        if self.stop_x is None:
            return self.x0 - self.P * c
        return self.stop_x + self.P * (self.c_stop - c)

    def _settle(self, t, c):
        if self.stop_x is None or t <= self.tA:
            return 0.0
        if t <= self.tS:
            return smooth((c - (self.c_stop - SETTLE_RAMP_UP)) / SETTLE_RAMP_UP)
        if t <= self.tD:
            return 1.0
        return 1.0 - smooth((c - self.c_stop) / SETTLE_RAMP_DOWN)

    def _look(self, t):
        v = 0.0
        for at, until, rise, fall in self.looks:
            v = max(v, smooth((t - at) / rise) * (1.0 - smooth((t - until) / fall)))
        return v

    def state(self, t):
        t = t % self.seconds
        if self.t0 is None or t < self.t0:
            return dict(visible=False, x=None, c=0.0, settle=0.0, look=0.0, standing=False)
        c = self._c(t)
        x = self._x(c)
        st = self._settle(t, c)
        standing = self.stop_x is not None and self.tS <= t <= self.tD
        return dict(visible=x > self.end_x, x=x, c=c, settle=st, look=self._look(t), standing=standing)

    def kicks(self):
        """Instants a foot leaves the ground: c = n + 0.1 (far foot) and n + 0.6 (near foot), every 0.5 cycle, while the person
        walks. Returns [(time, exact c, 'far'|'near')] over the loop, found by stepping the motion at 1/480 s."""
        out, step = [], 1.0 / 480
        t, prev = self.t0, None
        while t < self.seconds:
            c = self._c(t)
            k = math.floor((c - 0.1) / 0.5)
            if prev is not None and k > prev and self._x(c) > self.end_x:
                # the exact instant is where c crosses 0.1 + 0.5 k; the step is 1/480 s so take the step's time
                out.append((t, 0.1 + 0.5 * k, "far" if k % 2 == 0 else "near"))
            prev = k
            t += step
        return out

    def span(self):
        """(first time visible-on-the-way, last time on the lane) in seconds, from the motion."""
        t, last = self.t0, self.t0
        while t < self.seconds:
            if self._x(self._c(t)) > self.end_x:
                last = t
            t += 1 / 240
        return self.t0, last


class Timeline:
    def __init__(self, seconds=24.0, fps=24):
        self.seconds, self.fps = seconds, fps
        self.frames = int(round(seconds * fps))
        self.wind_gusts = []
        self.walkers = {}
        self.daylight = Daylight(seconds)
        self.lamp = Switch(seconds, 0.6, stutter=True)
        self.windows = Switch(seconds, 1.2)
        self.vending = Switch(seconds, 1.0)

    def gust(self, at, strength=1.0):
        self.wind_gusts.append((float(at), float(strength)))

    def walker(self, name, **kw):                    # lane=street_lane.LANE to walk along the lane in perspective
        w = Walk(self, name, **kw)
        self.walkers[name] = w
        return w

    def L(self, t):
        return self.daylight.L(t)

    def dusk(self, t):
        return self.daylight.dusk(t)

    def dawn(self, t):
        return self.daylight.dawn(t)

    def switch_value(self, name, t):
        return getattr(self, name).value(t)

    def events(self):
        """[{"name", "start", "end"}] in frames (end exclusive) of everything that happens, for the panel and the sound."""
        f = self.fps
        ev = []

        def add(name, a, b):
            a, b = a * f, b * f
            ev.append({"name": name, "start": int(round(a)) % self.frames, "end": min(self.frames, int(round(b)) if int(round(b)) > int(round(a)) else int(round(a)) + 1)})

        for i, (at, s) in enumerate(self.wind_gusts):
            add(f"gust_{i + 1}", at, at + 2.0) if at >= 1.0 else add(f"gust_{i + 1}", 0.0, at + 2.0)
        for n, w in self.walkers.items():
            a, b = w.span()
            add(f"{n}_cross", a, b)
            if w.stop_x is not None:
                add(f"{n}_stop", w.tA, w.tS)
            for j, (at, until, _, _) in enumerate(w.looks):
                add(f"{n}_look_up", at, until)
            for j, (at, nn, lv) in enumerate(w.lands):
                add(f"{n}_petals_land", at, at + 1.0)
        for s, e, to in self.daylight.segs:
            add("dusk" if to == "night" else "dawn", s, e)
        for nm in ("lamp", "windows", "vending"):
            for at, st in getattr(self, nm).ev:
                add(f"{nm}_{'on' if st else 'off'}", at, at + 0.8)
        ev.sort(key=lambda e: (e["start"], e["name"]))
        return {"fps": self.fps, "frames": self.frames, "events": ev}
