# Third-party notices

## go2rtc

`go2rtc\go2rtc_windows_amd64.exe` is go2rtc by Alexey Khit, https://github.com/AlexxIT/go2rtc, used unchanged.

MIT License

Copyright (c) 2022 Alexey Khit

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Centerpiece Companion Skin Studio

`studio\` holds the skin renderer (`model.js`, `space-effects.js`, `collection-v2-effects.js`, `games.js`, `collection-effects.js`, `motion.js`, `render.js`) and the Skin Studio collection skins (`studio\skins\*.cpskin`) from Centerpiece Companion, https://github.com/lilwoii/centerpiece-companion, used to show those skins moving in the keyboard tile. Changed here: in `hd-deep-sea.cpskin` (Abyssal Ballet) the moon jellies are rearranged at three depths, see-through, drifting further and beating all minute, with two more of them; in `storm-meadow.cpskin` the tornado sways further; and the HD photo skins (`hd-*.cpskin`) gained extra live layers (fish, dust, ice glints, stars, meteors, lightning, spray, embers, drizzle), photo movement (water, heat) and more reactions (taps, key releases, Caps Lock, Space, Enter, WASD), all drawn by the renderer above. Its licence is also in `studio\LICENSE`.

`studio\sdk\` holds Skin Studio's Unreal Engine 4.27 Device project (its `Tools\*.py` generator and the source of its SkinApi and SkinStudioDeviceBuilder editor plugins, no compiled binaries) and `keyboard-layout.json`, used to build interactive keyboard skins on the user's PC. Changes: the SkinStudioDeviceBuilder plugin's `LayerBlueprintBuilder.cpp` has this app's additions for the Aquarium koi (feeding, surfacing, slaps, key debounce), `Tools\device_materials.py` imports `Tools\device_xcc_effects.py` (this app's own key reactions, MIT like the rest of this app), and one shader variable name is changed in `Tools\device_materials.py`, `device_collections.py`, `device_particles.py` and `device_text.py` (same behaviour). Its licence is also in `studio\sdk\LICENSE`. The SkinApi plugin is by nun, MIT, with its licence in `studio\sdk\Device\SKINAPI-LICENSE.txt`. Unreal Engine itself is not included; it is installed by the user from Epic Games under Epic's own licence.

MIT License

Copyright (c) 2026 Centerpiece Companion contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## SkinApi Unreal plugin

`studio\sdk\Device\Plugins\SkinApi` (source only) is by nun, https://nun.tax, used as part of Skin Studio's Device project above. Changed here: its PC-only stand-in (`Source\Private\SkinApi.cpp`, never packaged into a skin, since the keyboard supplies the real SkinApi) can also play scripted key presses, save frames and log layer positions, to test a skin on the PC. Its licence is also in `studio\sdk\Device\SKINAPI-LICENSE.txt`.

MIT License

Copyright (c) 2025 nun (nun.tax)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Sprites for the key effects editor

The sprites in `studio\sprites\` are cut out of the photos below and animated for TileDock (wing beats, tail sway, breathing). The changes are ours; the photos stay their authors' and keep their licences. The firefly was drawn in code for TileDock and are covered by its own licence. The Koi sprite is the Living Koi Sanctuary art below, with its tail animated. Sprites people import, and 3D models they draw into sprites, stay on their own PC (`data\keyboard\sprites\`) and are never shipped.

| Sprite | Photo | Author | Licence |
|---|---|---|---|
| Peacock butterfly (`butterfly.png`) | [Aglais io - 3149.png](https://commons.wikimedia.org/wiki/File:Aglais_io_-_3149.png) | Amada44 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Kestrel (`bird.png`) | [Hovering Kestrel (46910785355).jpg](https://commons.wikimedia.org/wiki/File:Hovering_Kestrel_(46910785355).jpg) | caroline legg | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) |
| Barn owl (`owl.png`) | [Front view of a barn owl - Tyto alba - in flight.jpg](https://commons.wikimedia.org/wiki/File:Front_view_of_a_barn_owl_-_Tyto_alba_-_in_flight.jpg) | Dannymoore1973 | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Blue tang (`fish.png`) | [Acanthurus coeruleus - pone.0010676.g184.png](https://commons.wikimedia.org/wiki/File:Acanthurus_coeruleus_-_pone.0010676.g184.png), from Williams J. T. et al. (2010), PLoS ONE 5(5): e10676 | Williams, J. T.; Carpenter, K. E.; Van Tassell, J. L.; Hoetjes, P.; Toller, W.; Etnoyer, P.; Smith, M. | [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/) |
| Autumn leaf (`leaf.png`) | [Autumn Studio Colour (4035688996).jpg](https://commons.wikimedia.org/wiki/File:Autumn_Studio_Colour_(4035688996).jpg) (one leaf cut out) | THOR | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) |
| Tabby cat (`cat.png`) | [Cat named Pipi (2).png](https://commons.wikimedia.org/wiki/File:Cat_named_Pipi_(2).png) | Painjet | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

## Living Koi Sanctuary koi art

The koi pictures in `studio\aquarium\`, the Koi sprite (`studio\sprites\koi.png`, made from the Kohaku picture) and inside the included skin `skins\ai-koi.pak` (AI Koi) come from the koi sprite in the "Living Koi Sanctuary" Skin Studio skin (`studio\skins\hd-koi-pond.cpskin`), part of Centerpiece Companion's Skin Studio, https://github.com/lilwoii/centerpiece-companion. They are used for the koi in the Aquarium interactive-skin template and in AI Koi. `koi-kohaku.png` is the sprite itself; the other varieties were made from it by recolouring (`studio\aquarium\KoiVariants.cs.txt`). `studio\aquarium\NOTICE.txt` ships with them and says the same.

MIT License

Copyright (c) 2026 Centerpiece Companion contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Abyssal Ballet deep-sea photo and moon jelly painting

The background picture and the moon jelly picture inside the included skin `skins\abyssal-ballet-hd.pak` (Abyssal Ballet HD) are the "Photographic environment" and "Moon jelly" layers of the "Abyssal Ballet" Skin Studio skin (`studio\skins\hd-deep-sea.cpskin`), part of Centerpiece Companion's Skin Studio, https://github.com/lilwoii/centerpiece-companion, used unchanged as files. Abyssal Ballet HD animates them live with new shaders made for this app: the jellies' swimming, bell pulse, trailing and swaying tentacles, the water motion and the key reactions.

MIT License

Copyright (c) 2026 Centerpiece Companion contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Cipher Six figures and pistol

The figures inside the included game `skins\cipher-six.pak` (Cipher Six) are made from the mannequin and animations of the **Universal Animation Library** by Quaternius (https://quaternius.itch.io/universal-animation-library), and the agents' pistol is `Gun_Pistol` from the **Sci-Fi Essentials Kit** by Quaternius (https://quaternius.com/packs/scifiessentialskit.html). Both are released under CC0 1.0 Universal (public domain dedication, https://creativecommons.org/publicdomain/zero/1.0/), so no credit is required, but we give it anyway. We posed and rendered the models into sprite atlases with our own tools and painted the clothes on ourselves. The sets, vehicles, effects and shaders are our own work, made for this app.

## MSI monitor control protocol

The MSI monitor tile (`companion\MsiMonitor.cs`, `widget\scripts\msi.js`) is our own code. The register codes, value lists and frame format it uses come from the protocol notes of **display-control-lite** by RainbowGravity (https://github.com/RainbowGravity/display-control-lite, MIT licence) and **msi-mpg-271qr-control** by storkme (https://github.com/storkme/msi-mpg-271qr-control). No code from either project, or from MSI, is included. MSI and MPG are trademarks of Micro-Star International; this app is not made or endorsed by MSI.

## Rain on Glass, Frozen Lake and Bioluminescent Bay pictures

The pictures inside the included skins below are made from these photos. We cropped, retouched and graded them; the
animation and every key reaction are our own shaders. Ink in Water uses no outside art.

| Skin | Photo | Author | Licence |
|---|---|---|---|
| Rain on Glass (`rain-on-glass.pak`) | [Shanghai Bund](https://polyhaven.com/a/shanghai_bund) (Poly Haven HDRI, blurred into bokeh) | Greg Zaal | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Frozen Lake (`frozen-lake.pak`) | [Slippery (174064673).jpeg](https://commons.wikimedia.org/wiki/File:Slippery_(174064673).jpeg) (cropped) | Simon Matzinger | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |
| Bioluminescent Bay (`bioluminescent-bay.pak`) | [Bioluminescence in San Diego.jpg](https://commons.wikimedia.org/wiki/File:Bioluminescence_in_San_Diego.jpg) (cropped, two figures removed) | Saltytog | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

## Forge, Zen Garden and Neon Alley pictures

The included keyboard skins Forge, Zen Garden and Neon Alley are built on these pictures; the animation and key
reactions are our own shaders.

- Forge: "Embers 01" by Jens Buurgaard Nielsen, public domain,
  https://commons.wikimedia.org/wiki/File:Embers_01.JPG. Cropped, scaled and darkened at the edges.
- Zen Garden: "Takao Komagino Garden - Jul 31, 2021 (3)" by Junpei Abe, licensed under CC BY 2.0
  (https://creativecommons.org/licenses/by/2.0/),
  https://commons.wikimedia.org/wiki/File:Takao_Komagino_Garden_-_Jul_31,_2021_(3).jpg. Changes: cropped, scaled,
  toned down and warmed; the gravel is relit by the skin's shaders.
- Neon Alley: texture colour maps from Poly Haven (https://polyhaven.com), CC0 1.0 Universal
  (https://creativecommons.org/publicdomain/zero/1.0/), credited anyway: Brick Wall 10 (Dimitrios Savva), Concrete
  Wall 008 (Dario Barresi, Charlotte Baglioni), Rusty Metal Shutter (Charlotte Baglioni) and Asphalt 02 (Rob Tuytel),
  cropped, tiled and graded inside our own drawing.

Aurora Peaks uses no outside art.

## Night In keyboard skin
Original SVG art drawn for this app. The brand stickers on the fridge are used with permission of their owners: Static Labz, Static Sift, Humboldt Hash, Snobs, Lilacs, Chosen, Heads x Wizard Trees, Melt the Wrld, Six Star Flavor Duos, Terp City, Building Bridges, Mr Gas Labz (lettering only), Tea Time, Bassy Taffy. The Elements name on the TV is used with permission. These names belong to their owners and are not covered by this app's licence.

## Nanoleaf Thread light protocol

How Nanoleaf's Thread lights are spoken to directly (companion/NanoleafLtpdu.cs) was written from the notes and
recorded messages of zackman0010/ha-nanoleaf-ltpdu (https://github.com/zackman0010/ha-nanoleaf-ltpdu, MIT License,
Copyright (c) 2026 Zachary Sistrunk) and the research of roysjosh. Its X25519 arithmetic follows TweetNaCl
(https://tweetnacl.cr.yp.to, public domain).

## Insta360 Link webcam modes

The numbers that switch the webcam's AI modes (`companion/Webcam.cs`) are protocol facts worked out and published by
schlarpc, vrwallace (MIT License), csmarshall (MIT License) and satishlokkoju (MIT License). None of their code is
included. Insta360 is a trademark of its owner; this app is not connected with them.

## Pear Desktop

The way TileDock's own YouTube Music player adds, moves, removes and jumps to songs in the queue (`companion\ytm-page.js`)
follows Pear Desktop (https://github.com/pear-devs/pear-desktop), MIT License, copyright (c) its contributors. No files
of it are included.
