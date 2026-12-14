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

## Living Koi Sanctuary koi art

The koi pictures in `studio\aquarium\` and inside the included skin `skins\ai-koi.pak` (AI Koi) come from the koi sprite in the "Living Koi Sanctuary" Skin Studio skin (`studio\skins\hd-koi-pond.cpskin`), part of Centerpiece Companion's Skin Studio, https://github.com/lilwoii/centerpiece-companion. They are used for the koi in the Aquarium interactive-skin template and in AI Koi. `koi-kohaku.png` is the sprite itself; the other varieties were made from it by recolouring (`studio\aquarium\KoiVariants.cs.txt`). `studio\aquarium\NOTICE.txt` ships with them and says the same.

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
