# Scene plan

Fill this before writing any code and show it to the owner. With a reference image, every row is read from the image: you
copy its layout, focal colour and mood, then rebuild them from parts (you do not paste the picture).

| Item | What to write | Tram stop (example) |
|---|---|---|
| Place and moment | one line | a seaside hill town's tram stop at blue hour |
| The event | what happens, start → end, and how the loop closes on the same state | tram comes out of a tunnel, stops, two get off, a latecomer boards, it leaves behind a rock; the bench passenger stays |
| Leading line | the line that crosses the frame | the track, diagonal |
| Focal colour | one saturated colour and what carries it; what must not stand in front of it | the tram's green; nobody in front of its side |
| Build upward | what makes the world tall enough for a portrait frame | four terraces of houses, a bell tower on top |
| Background | sky, far layer, what stays dark | near-black sky, moon, stars, dark sea with glints |
| Lights | each light source and what it lands on | six lamps (platform, road, stair lane), lit windows, vending machine, tram windows and headlight, crossing lamps |
| Parts | existing kit parts to reuse; new parts to add to `kit.py` | tram, lamp_post, signal, house, tower, cherry, bush, laundry, person, rock_mass (tunnel), hut |
| Covers | where every moving thing appears and disappears, and what hides it | tunnel mouth (left), rock (right), lodge (people) |
| People | who, how many, where each one goes; who stays for the loop | bench sitter (stays), two alighting, one latecomer |
| Life | what the one wind moves; particles (kind, count, where) | cherry blossoms, bushes, laundry; 40 blossom petals |
| Timeline | events in order with frames (loop 576) | blink 16–160, arrive 24–152, door 164, off 172/186, board 192, door 306, depart 336–436, blink 328–444 |
| Sound | event → sound kind; beds | blink → crossing bell (repeat), arrive/depart → tram bell, door → door, tram speed → wheels; beds: waves, wind |
| Object ids | pass_index per group (background ids are 0 sky, and two of your choice for moon/stars and sea) | 1 ground … 8 props, 9 moon/stars, 10 sea |
