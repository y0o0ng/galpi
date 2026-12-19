"""The lane of plan-street as a ground line in the picture's own perspective, so people walk ALONG it.

Measured on picture-1.png (work/plan-street/fix-notes.md), in frame pixels (1080 x 1440; frame = raw x 1.0547, rows - 60):
the garden wall's foot line (rises to the right) and its coping line (falls to the right) meet at a vanishing point
VP = (1576, 1034), right of the frame (least-squares lines through the measured points). The wall is 1.77 m high (the vending machine beside it is 1.8 m), which gives a camera
height of about 0.57 m: px per metre on the ground = (row - horizon) / 0.57. The horizon row of the old estimate (895) does not
agree with the wall's lines and is not used.

    lane = Lane()                       # the walkers' line: a ground line through VP, THROUGH
    lane.row(x), lane.scale(x)          # ground row and px per metre of the line at screen x
    lane.z(x), lane.x(z)                # metres along the line toward the camera <-> screen x (z grows as a walker comes nearer)
    lane.depth_row_per_m(x)             # rows per metre of depth near x (for shadows)
    lane.joint(x, q)                    # a hip-relative point (u forward, v up, metres) of a person whose hip stands at screen x
                                        # -> (screen x, screen y); u runs along the line, so the foot of a planted step is a
                                        # fixed point on the ground whatever the perspective does to the person

A person walking along the line shows the camera a three-quarter view: the lane runs `alpha` degrees off the camera axis.
The drawn person is a profile; `joint` squeezes every point along the line the way the camera does (sin(alpha) at the middle
of the lane) and the walker part keeps the width of its limbs.
"""
import math

VP = (1576.0, 1034.0)
CAMERA_H = 0.57          # m, from wall height 1.77 m and the wall's own scale
F = 1100.0               # px; the focal length is not measurable in this picture (850..1460 fit): the middle value
CX = 540.0
THROUGH = (300.0, 1230.0)   # the line passes here (screen) and through VP. It was (300, 1143) (2 m in front of the wall): the people
                            # were 21 cells tall and unreadable on a phone; this line is 2.6 m nearer the camera at x = 300 (1.8 x the size)


class Lane:
    def __init__(self, vp=VP, camera_h=CAMERA_H, f=F, cx=CX, through=THROUGH):
        self.xv, self.yh = vp
        self.hc, self.f, self.cx = camera_h, f, cx
        self.m = (through[1] - self.yh) / (self.xv - through[0])          # rows per px of x toward VP
        self.tan_a = (self.xv - cx) / f                                   # the line's angle to the camera axis
        self.alpha = math.atan(self.tan_a)
        self.cos_a, self.sin_a = math.cos(self.alpha), math.sin(self.alpha)
        self.d0 = self.f / self.scale(1000.0)                             # depth of the reference point z = 0 (x = 1000)

    def row(self, x):
        return self.yh + self.m * (self.xv - x)

    def scale(self, x):
        return self.m * (self.xv - x) / self.hc

    def depth(self, x):
        return self.f / self.scale(x)

    def z(self, x):
        return (self.d0 - self.depth(x)) / self.cos_a

    def x(self, z):
        d = self.d0 - z * self.cos_a
        if d <= 0.05:                    # past the camera
            return -1.0e6
        return self.xv - (self.f / d) * self.hc / self.m

    def depth_row_per_m(self, x):
        return (self.row(x) - self.yh) ** 2 / (self.f * self.hc)

    def joint(self, x, q):
        """Screen point of the hip-relative point q = (u forward, v up) in metres, the hip's ground point at screen x."""
        z = self.z(x) + q[0]
        xs = self.x(z)
        return xs, self.row(xs) - q[1] * self.scale(xs)


LANE = Lane()
