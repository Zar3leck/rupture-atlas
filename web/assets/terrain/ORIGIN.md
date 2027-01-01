# Ground height of ChimeraMain

`ground-2m.bin` and `ground.json` give the height of the bare ground of the world, every 2 m, over the extent of the map;
`ground-8m-landscape.bin` covers the whole landscape (13 km) every 8 m, keeping the highest ground within 4 m;
`relief-8m.bin` is one point out of four of the first grid (751 x 751), for the map in relief of the page (`web/public/js/map3d.js`).
They come from the collision of the landscape stored in the files of the StarRupture client (build 27247824), read without
changing anything. © Creepy Jar, like every resource taken from the game: outside the licence of this project.

Used by the server to teleport a player onto a point of the map (`web/server/terrain.cjs`). Only the bare ground is known:
rocks placed on it, buildings, platforms and the structure of the reactor are above it. Caves are below it; the holes list the
cave entrances. The interior of the Forgotten Engine (Y above 400 000) is a separate place with its own floors.

## Real surface (26 December 2026)

`surface-8m.bin` gives what really stands at each point every 8 m (751 x 751, same coding, 0 = not measured): the ground, the rocks,
cliffs and pillars placed on it, the large structures of the level. It was measured in the running game (build 27247824): one ray
from the sky per point, the area loaded around a connected player, 462 000 points within the edge of the radiation. Beyond it the
points are not measured. `relief-8m.bin` is now this surface, completed by the bare ground where it is not measured: the map in
relief shows the pillars at their height (up to 459 m above the ground), and the server puts a teleported player on a rock, not in it.

`rock-cliff.jpg` is the layered rock drawn on the cliffs of the map in relief: the texture `T_CliffRock_E_Tiling_D` of the game
(`/Game/Chimera/Environment/Rocks/Rock_Textures_Tiling/`), reduced to 512 px. © Creepy Jar, outside the licence of this project.

## The map in 3D: the shapes of the game (26 December 2026)

The map in relief no longer draws heights measured from the sky (stretched rocks, needles, filled arches): it draws the bare ground
of the game and, on it, the shapes of the game themselves at the places the level gives them. Read from the client of the game
(build 27247824, read only); the places come from the level files of the server.

- `ground-bare-8m.bin`: the bare ground (the landscape of the game alone), 751 x 751 heights every 8 m, same coding as
  `relief-8m.bin`. `relief-8m.bin` (the measured surface) is only used when the rocks are missing.
- `structures.json` and `structures.bin`: 244 models of structures (the Forgotten Engine, its pipes and trestles, the outposts, the
  abandoned bases) and their 6 416 poses outdoors. Each model is the lightest level of detail of the game under 2 600 points, or that
  level thinned out. For each model: points (Int16 x 3 across its box), a colour a point, triangles (Uint16), then its poses
  (Float32 x 12: the three axes of the model in the world, then its place, in cm). The colour of a point is the one of the material of the game on that part of
  the model (see `skins.jpg` below); ours, chosen from the name of the material, only where its settings could not be read.
- `rocks.json`, `rocks.bin`, `rocks-far.bin` and `rocks/<x>_<y>.bin`: 68 models of rocks, cliffs and ore (260 points at most) and
  their 1 055 031 poses of 4 m and more inside the map (the invisible « Collider » models are left out). A pose is 24 bytes: place
  (Float32 x 3), turn (a quaternion, Int8 x 4), size (Uint16 x 3, in 1/256), model (Uint16). The 145 268 large ones (20 m and more)
  are in `rocks-far.bin` for the whole map; the others come by squares of 512 m, the middle ones (9 m and more) then the small ones,
  asked for when the map shows the place.

`metal-hull.jpg` is the worn metal used as grain on the structures: the texture `T_Qra_world_metal_basecolor` of the game
(`/Game/Chimera/Buildings/ForgottenEngine/Materials/`), its level of 512 px. `rock-cliff.jpg` (above) is the rock of the rocks.

`ground-gravel.jpg` and `ground-moss.jpg` are the gravel and the moss of the ground, those the landscape of the game names in its own
material (`MI_Landscape2_Nanite`): `T_Icelandic_Rocky_Ground_vglndb0g_2K_D` (`/Game/Megascans/Surfaces/`) and `T_NatureMoss_D`
(`/Game/Chimera/Environment/Moss/`), at 512 px, each divided by its own blurred copy (128 = neutral); their mean colours are in the
shader. `ground-fire.jpg` is `T_Burning_D` (`/Game/Chimera/EnviroWave/HeatWave/`), the fire the game lays on what burns.

After a fire wave everything grows back at the pace of the curves of the game (`C_…Growback…`, same folder): the ground first, then the
moss, the plants last. Each plant follows the curve its material names (`CA_PlantsGrowbackAndEffectsFadeAtlas`).

`skins.jpg` holds the colour textures of the materials of the game used by those models (168 textures, squares of 256 px, 8 a row),
each from its level of 512 px. A model wears the texture of its material where the game gives it places on that texture, under
the tint of the material read from its settings in the game (`Diffuse`, `Albedo Tint`, `Texture Tint`, `Color Mult`…, with a little of its wear
colour); a model thinned out keeps the mean colour of its material. Obelisks stand where the level puts their spawners, with the
model of their sheet in the game; geoscanners at their places of the map, with the models of theirs.

`kit.json` and `kit.bin`: the models of each building sheet of the game (412 sheets `DA_…`, 573 models),
made like the structures. The sheet of a building names its models; the save of a world names the sheet of everything the players
built, with its place, height and turn: the map in 3D draws those models there. Destroyed variants, previews and collision shells
are left out; a few sheets have no model of their own (lootable wrecks and bodies, drone poles, ziplines).

`skins-cut.jpg` is the cut of the squares of `skins.jpg` (white where the texture is solid): the alpha of the textures of the game
that have one (branches, leaves, grates). Trees and the other plants laid in the level are drawn with it, where their texture
could be read; a plant whose texture could not be read is left out. Since 31 December 2026 each part of a plant wears the texture of
its own material (leaves, bark, flowers), every plant stands with the orientation it has in the level, and the trunks of the trees,
which have no light level of detail in the game, are thinned like the rocks and wear their bark. The parts of a building are assembled as the plan of the
game says (kit version 2: each part with its place in the building). The base tower is the whole shape the game keeps for
placing it (`SM_BaseCore_dummy`), its colours chosen by us after the game; the green light of the platforms is drawn by us.

All these files: © Creepy Jar, outside the licence of this project.

`openings.png` marks where the landscape of the game has no ground (the mouths of the caves): 3 000 × 3 000 points of 2 m over the
square of the map, white = no ground. It comes from the visibility layer of the landscape collision of the game (build 27247824),
read on 17 December 2026; the 3D view does not draw the ground there. The floors of the caves (flat rocks, gravel) are laid with the
other rocks since 31 December 2026.

`ground-cover.png` and `ground-tint.png` say what the ground is made of, place by place, in the 3D view (since 31 December 2026).
Their shapes come from the masks of the world generation of the game (build 27247824, `Maps/ChimeraMain/ProceduralWorldGeneration`:
one picture of 255 points per landscape component of 254 m): red of `ground-cover.png` = bare ground (the main mask of the
landscape brushes: gravel, beds of erosion), green = strength of a place apart, blue = wet ground around the water;
`ground-tint.png` = the colour of that place (under the trees, on the titanium, wolfram, calcium and helium deposits, sulphur
gravel, oil sand, goethite ground). The colours are chosen by us after the game: its landscape material is not decoded.

Since 31 December 2026 the parts of a model wear the material the game gives them: the order of the materials is read in the
model itself (`StaticMaterials`), not guessed from the order of its imports (784 models of 1 388 were wrong). The rocks keep up
to 1 000 points (420 before). The oil of the game is drawn black and shiny. The living vines that close a cave and its heart
(`SM_CaveVines`, `SM_CaveHeart_Weak_Point_Vines`, `SM_Cave_Heart`) stand at each cave, glow a little (colour of ours), and the
vines are not drawn while the planet is burnt.
