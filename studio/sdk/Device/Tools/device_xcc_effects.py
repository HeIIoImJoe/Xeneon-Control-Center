# Extra key reactions added by Xeneon Control Center (not part of Centerpiece Companion's Skin Studio).
#
# Each one is HLSL run inside a layer material's per-press block (device_materials.py), with these in scope:
#   delta     the pixel's offset from the pressed key's centre, in skin pixels (x right, y down)
#   p         how far through the reaction it is, 0 to 1
#   fade      (1 - p) ^ 1.6
#   intensity the rule's strength
#   light     what it sets: 0 to ~1.5, added to the layer as the rule's colour
# The Blueprint side passes every press to the material in the same way (time, key position, strength), so no
# change to the editor plugins is needed. Names start with xc so nothing here hides the material's own variables.
# Every shape keeps to a box around the key ([branch]) where it can, so idle pixels cost almost nothing.

SHAPES = {
    # (keyglow) The key itself lights up: a rounded key-shaped glow that swells a little and fades.
    'keyglow': '{float2 xcQ=abs(delta)-float2(44.0+p*16.0,40.0+p*14.0);float xcD=length(max(xcQ,0.0))+min(max(xcQ.x,xcQ.y),0.0)-10.0;'
            '[branch] if(xcD<70.0){light=(xcD<0.0?0.6:exp(-xcD*xcD/220.0)*0.9)*fade;}}\n',
    # Three rings, one after another, each softer than the last.
    'echo': '[branch] if(all(abs(delta)<p*440.0+50.0)){float xcR=length(delta);[unroll] for(int xcK=0;xcK<3;xcK++){float xcP=saturate(p*1.3-xcK*0.15);'
            'float xcD=xcR-xcP*420.0;light+=exp(-xcD*xcD/40.0)*(1.0-xcK*0.3)*step(0.001,xcP);}light*=fade;}\n',
    # Thin beams shoot out along the key's row and column.
    'crosshair': '{float xcReach=p*1500.0+30.0;float xcH=exp(-delta.y*delta.y/8.0)*step(abs(delta.x),xcReach)*exp(-abs(delta.x)/700.0);'
                 'float xcV=exp(-delta.x*delta.x/8.0)*step(abs(delta.y),xcReach)*exp(-abs(delta.y)/260.0);'
                 'light=(max(xcH,xcV)+exp(-dot(delta,delta)/260.0))*fade;}\n',
    # A wave of light runs both ways along the key's row.
    'sweep': '[branch] if(abs(delta.y)<80.0){float xcBand=exp(-delta.y*delta.y/1000.0);float xcFront=abs(delta.x)-p*1700.0;'
             'light=xcBand*(exp(-xcFront*xcFront/1800.0)+step(xcFront,0.0)*0.16)*fade;}\n',
    # A beam of light rises from the key to the top of the screen.
    'pillar': '[branch] if(abs(delta.x)<70.0 && delta.y<40.0){float xcTop=-p*720.0;float xcBeam=exp(-delta.x*delta.x/(140.0+p*700.0));'
              'float xcOn=smoothstep(xcTop-50.0,xcTop+30.0,delta.y)*smoothstep(40.0,0.0,delta.y);'
              'light=xcBeam*xcOn*(1.0-saturate(-delta.y/760.0)*0.6)*fade*1.2;}\n',
    # Six petals open out of the key and turn as they fade.
    'bloom': '[branch] if(all(abs(delta)<210.0)){float xcR=length(delta);float xcA=atan2(delta.y,delta.x)+p*1.3;float xcPetal=abs(cos(xcA*3.0))*(40.0+p*160.0);'
             'float xcE=xcR-xcPetal;light=(exp(-xcE*xcE/30.0)+step(xcE,0.0)*0.22)*step(xcR,xcPetal+24.0)*fade;}\n',
    # Spiral arms whirl out of the key.
    'vortex': '[branch] if(all(abs(delta)<280.0)){float xcR=length(delta)+1.0;float xcA=atan2(delta.y,delta.x);'
              'float xcArm=pow(abs(cos(xcA*2.0-xcR*0.045+p*9.0)),14.0);light=xcArm*exp(-xcR/(40.0+p*190.0))*fade*1.6;}\n',
    # A hexagon of light grows from the key.
    'hexwave': '[branch] if(all(abs(delta)<p*480.0+50.0)){float2 xcA=abs(delta);float xcHex=max(xcA.x*0.866+xcA.y*0.5,xcA.y);float xcD=xcHex-p*440.0;'
               'light=(exp(-xcD*xcD/34.0)+step(xcD,0.0)*0.05)*fade;}\n',
    # A spark rises from the key, swaying, with a trail behind it.
    'ember': '[branch] if(abs(delta.x)<70.0 && delta.y<40.0 && delta.y>-520.0){float2 xcHead=float2(sin(p*9.0)*14.0,-p*480.0);float2 xcO=delta-xcHead;'
             'float xcTrail=step(xcHead.y,delta.y)*step(delta.y,0.0)*exp(-delta.x*delta.x/14.0)*exp(-(delta.y-xcHead.y)/140.0)*0.6;'
             'light=(exp(-dot(xcO,xcO)/50.0)*1.4+xcTrail)*saturate(1.2-p);}\n',
    # A white-hot core, a ring and rays: a big hit.
    'nova': '[branch] if(all(abs(delta)<p*540.0+100.0)){float xcR=length(delta);float xcCore=exp(-xcR*xcR/(600.0+p*3000.0))*pow(1.0-p,2.5)*1.4;'
            'float xcD=xcR-p*540.0;float xcRing=exp(-xcD*xcD/(60.0+p*400.0))*fade;float xcA=atan2(delta.y,delta.x);'
            'float xcRays=pow(abs(cos(xcA*8.0)),40.0)*exp(-xcR/(80.0+p*240.0))*fade;light=xcCore+xcRing*0.8+xcRays;}\n',
    # Bars of light jump sideways around the key, like a broken signal.
    'glitch': '[branch] if(abs(delta.y)<80.0 && abs(delta.x)<380.0){float xcRow=floor((delta.y+80.0)/9.0);float xcTick=floor(p*14.0);'
              'float xcH=frac(sin(xcRow*12.9898+xcTick*78.233)*43758.5453);float xcOff=(xcH-0.5)*260.0*(1.0-p);'
              'float xcSeg=step(0.62,xcH)*step(abs(delta.x-xcOff),40.0+xcH*140.0);light=xcSeg*fade*(0.5+0.5*frac(xcH*7.0))*(1.0-abs(delta.y)/80.0);}\n',
    # A sound wave ripples out along the key's row.
    'soundwave': '[branch] if(abs(delta.y)<90.0){float xcEnv=exp(-abs(delta.x)/(120.0+p*700.0));float xcY=sin(delta.x*0.045-p*26.0)*60.0*xcEnv;'
                 'float xcD=delta.y-xcY;light=exp(-xcD*xcD/8.0)*fade*saturate(xcEnv*3.0);}\n',
    # A heart that swells and floats up as it fades.
    'heart': '{float xcS=40.0+p*90.0;float2 xcQ=float2(delta.x,-(delta.y+p*120.0))/xcS*1.15;xcQ.y+=0.15;float xcB=dot(xcQ,xcQ)-1.0;'
             'float xcF=xcB*xcB*xcB-xcQ.x*xcQ.x*xcQ.y*xcQ.y*xcQ.y;'
             # Distance to the outline in pixels, from the curve's own slope, so the edge is an even line at every size.
             'float2 xcG=float2(6.0*xcB*xcB*xcQ.x-2.0*xcQ.x*xcQ.y*xcQ.y*xcQ.y,6.0*xcB*xcB*xcQ.y-3.0*xcQ.x*xcQ.x*xcQ.y*xcQ.y);float xcD=xcF/max(length(xcG),.05)*xcS/1.15;'
             'light=(step(xcF,0.0)*0.35+exp(-xcD*xcD/10.0)*1.1+exp(-max(xcD,0.0)/14.0)*0.25*step(0.0,xcF))*step(dot(xcQ,xcQ),3.0)*fade;}\n',
    # A five-pointed star that grows and turns.
    'star': '[branch] if(all(abs(delta)<p*270.0+60.0)){float xcR=length(delta);float xcA=atan2(delta.y,delta.x)+p*2.0;'
            'float xcEdge=(30.0+p*240.0)*(0.42+0.58*pow(abs(cos(xcA*2.5)),3.0));float xcD=xcR-xcEdge;light=(exp(-xcD*xcD/20.0)+step(xcD,0.0)*0.12)*fade;}\n',
    # Jagged cracks shoot out of the key, like breaking glass.
    'shatter': '[branch] if(all(abs(delta)<saturate(p*4.0)*330.0+30.0)){float xcR=length(delta);float xcL=0.0;[unroll] for(int xcK=0;xcK<9;xcK++){'
               'float xcH=frac(sin(xcK*91.7+3.1)*43758.5453);float xcAng=xcK*0.6981+(xcH-0.5)*0.5;float2 xcDir=float2(cos(xcAng),sin(xcAng));float xcAlong=dot(delta,xcDir);'
               'float xcJag=sin(xcAlong*0.09+xcH*6.0)*6.0;float xcPerp=abs(dot(delta,float2(-xcDir.y,xcDir.x))-xcJag);float xcLen=saturate(p*4.0)*(160.0+xcH*160.0);'
               'xcL+=exp(-xcPerp*xcPerp/3.0)*step(0.0,xcAlong)*step(xcAlong,xcLen)*(1.0-xcAlong/(xcLen+1.0)*0.5);}light=(min(xcL,1.2)+exp(-xcR*xcR/300.0)*0.8)*fade;}\n',
    # A splash of ink spreads from the key with a wobbly edge.
    'ink': '[branch] if(all(abs(delta)<190.0)){float xcR=length(delta);float xcA=atan2(delta.y,delta.x);float xcG=1.0-pow(1.0-saturate(p*2.5),3.0);'
           'float xcEdge=xcG*(110.0+sin(xcA*7.0+2.0)*18.0+sin(xcA*13.0)*10.0+sin(xcA*3.0+1.0)*14.0);float xcD=xcR-xcEdge;'
           'light=(smoothstep(2.0,-2.0,xcD)*0.55+exp(-xcD*xcD/18.0)*0.6)*fade;}\n',
    # A magic circle: two rings, turning marks and a six-pointed star.
    'rune': '[branch] if(all(abs(delta)<190.0)){float xcR=length(delta);float xcA=atan2(delta.y,delta.x);float xcIn=saturate(p*5.0);float xcR1=150.0*(0.6+0.4*xcIn);float xcR2=xcR1*0.8;'
            'float xcD1=xcR-xcR1;float xcD2=xcR-xcR2;float xcRing=exp(-xcD1*xcD1/6.0)+exp(-xcD2*xcD2/4.0)*0.8;float xcTicks=step(xcR2+3.0,xcR)*step(xcR,xcR1-3.0)*step(0.8,cos(xcA*18.0+p*8.0));'
            'float2 xcP=float2(cos(xcA-p*3.0),sin(xcA-p*3.0))*xcR;float xcHx=abs(xcP.x);float xcT1=abs(max(xcHx*0.866+xcP.y*0.5,-xcP.y)-xcR2*0.5);float xcT2=abs(max(xcHx*0.866-xcP.y*0.5,xcP.y)-xcR2*0.5);'
            'float xcStar=(exp(-xcT1*xcT1/3.0)+exp(-xcT2*xcT2/3.0))*step(xcR,xcR2);light=(xcRing+xcTicks*0.6+xcStar*0.8)*fade*xcIn;}\n',
    # A comet shoots up and away from the key with a long tail.
    'comet': '{float2 xcDir=float2(0.94,-0.34);float2 xcO=delta-xcDir*(p*850.0);float xcAlong=dot(xcO,-xcDir);float xcPerp=abs(dot(xcO,float2(0.34,0.94)));'
             'float xcTail=step(0.0,xcAlong)*exp(-xcAlong/(60.0+p*160.0))*exp(-xcPerp*xcPerp/(6.0+xcAlong*0.25));light=(exp(-dot(xcO,xcO)/60.0)*1.5+xcTail*0.9)*saturate(1.3-p);}\n',
    # Frost crystals grow out of the key in six branches.
    'frost': '[branch] if(all(abs(delta)<250.0)){float xcR=length(delta);float xcA=atan2(delta.y,delta.x);float xcM=xcA-1.0472*floor(xcA/1.0472+0.5);float2 xcL=float2(cos(xcM),sin(xcM))*xcR;'
             'float xcGrow=sqrt(p)*230.0;float xcArm=exp(-xcL.y*xcL.y/3.0)*step(xcL.x,xcGrow);float xcTw=xcL.x-floor(xcL.x/34.0)*34.0;'
             'float xcTwig=exp(-pow(abs(xcL.y)-xcTw*0.7,2.0)/3.0)*step(abs(xcL.y),14.0*(1.0-xcL.x/(xcGrow+1.0)))*step(xcL.x,xcGrow)*step(20.0,xcL.x);'
             'light=(xcArm+xcTwig*0.7+exp(-xcR*xcR/200.0))*fade;}\n',
    # A firework shell: sparks fly out, then fall and twinkle.
    'firework': '[branch] if(all(abs(delta-float2(0.0,60.0))<300.0)){float xcL=0.0;float xcE=1.0-pow(1.0-p,2.5);[unroll] for(int xcK=0;xcK<12;xcK++){'
                'float xcH=frac(sin(xcK*37.13+1.7)*43758.5453);float xcAng=xcK*0.5236+xcH*0.3;float2 xcPos=float2(cos(xcAng),sin(xcAng))*xcE*(170.0+xcH*60.0)+float2(0.0,p*p*110.0);'
                'float2 xcO=delta-xcPos;xcL+=exp(-dot(xcO,xcO)/(14.0+p*10.0));}light=(xcL*1.3+exp(-dot(delta,delta)/400.0)*pow(1.0-p,4.0))*fade*(0.75+0.25*sin(p*40.0));}\n',
}


# ---------- Key effects drawn as small quads (layer type 'keysprites') ----------
#
# The old way drew every key reaction in one full-screen layer: each pixel, every frame, checked every reaction's last 4
# presses, even with nothing pressed. Here each (reaction, press) gets its own quad from a pool of 4 per reaction (the
# Blueprint's own 4 press slots). The vertex shader puts the quad around the press, sized to the effect at that moment,
# and folds it away when the effect has ended; the pixel shader draws only that one effect. Idle costs nothing, and a
# press costs only the pixels its effect covers.

# Each effect's box around the press, in skin pixels, as (left, top, right, bottom) HLSL using p (0..1 through it).
BOXES = {
    'ripple': ('-(p*320.0+28.0)', '-(p*320.0+28.0)', 'p*320.0+28.0', 'p*320.0+28.0'),
    'shockwave': ('-(p*650.0+28.0)', '-(p*650.0+28.0)', 'p*650.0+28.0', 'p*650.0+28.0'),
    'burst': ('-(p*170.0+72.0)', '-(p*170.0+72.0)', 'p*170.0+72.0', 'p*170.0+72.0'),
    'sparkle': ('-(p*170.0+72.0)', '-(p*170.0+72.0)', 'p*170.0+72.0', 'p*170.0+72.0'),
    'heat': ('-300.0', '-300.0', '300.0', '300.0'),
    'keyglow': ('-150.0', '-140.0', '150.0', '140.0'),
    'echo': ('-(saturate(p*1.3)*420.0+30.0)', '-(saturate(p*1.3)*420.0+30.0)', 'saturate(p*1.3)*420.0+30.0', 'saturate(p*1.3)*420.0+30.0'),
    # Two thin lines and a dot: five boxes that do not overlap, so nothing is drawn twice.
    'crosshair': [('-45.0', '-45.0', '45.0', '45.0'),
                  ('-max(p*1500.0+30.0,45.0)', '-14.0', '-45.0', '14.0'), ('45.0', '-14.0', 'max(p*1500.0+30.0,45.0)', '14.0'),
                  ('-14.0', '-max(min(p*1500.0+30.0,700.0),45.0)', '14.0', '-45.0'), ('-14.0', '45.0', '14.0', 'max(min(p*1500.0+30.0,700.0),45.0)')],
    'sweep': ('-(p*1700.0+120.0)', '-80.0', 'p*1700.0+120.0', '80.0'),
    'pillar': ('-70.0', '-(p*720.0+60.0)', '70.0', '40.0'),
    'bloom': ('-(p*160.0+70.0)', '-(p*160.0+70.0)', 'p*160.0+70.0', 'p*160.0+70.0'),
    'vortex': ('-280.0', '-280.0', '280.0', '280.0'),
    'hexwave': ('-(p*480.0+50.0)', '-(p*480.0+50.0)', 'p*480.0+50.0', 'p*480.0+50.0'),
    'ember': ('-70.0', '-(p*480.0+40.0)', '70.0', '40.0'),
    'nova': ('-(p*540.0+100.0)', '-(p*540.0+100.0)', 'p*540.0+100.0', 'p*540.0+100.0'),
    'glitch': ('-380.0', '-80.0', '380.0', '80.0'),
    'soundwave': ('-min(4.0*(120.0+p*700.0),1920.0)', '-90.0', 'min(4.0*(120.0+p*700.0),1920.0)', '90.0'),
    'heart': ('-(p*126.0+80.0)', '-(p*246.0+80.0)', 'p*126.0+80.0', '80.0'),
    'star': ('-(p*270.0+60.0)', '-(p*270.0+60.0)', 'p*270.0+60.0', 'p*270.0+60.0'),
    'shatter': ('-(saturate(p*4.0)*330.0+30.0)', '-(saturate(p*4.0)*330.0+30.0)', 'saturate(p*4.0)*330.0+30.0', 'saturate(p*4.0)*330.0+30.0'),
    'ink': ('-190.0', '-190.0', '190.0', '190.0'),
    'rune': ('-190.0', '-190.0', '190.0', '190.0'),
    'comet': ('-60.0', '-(p*289.0+60.0)', 'p*800.0+60.0', '60.0'),
    'frost': ('-250.0', '-250.0', '250.0', '250.0'),
    'firework': ('-300.0', '-240.0', '300.0', '360.0'),
}
SPRITE_EFFECTS = set(BOXES)
FIELDS = ['Time', 'X', 'Y', 'Strength']
MAX_QUADS = 210  # the most quads Unreal's particle mesh builder makes


def boxes(effect):
    box = BOXES[effect]
    return box if isinstance(box, list) else [box]


def quad_count(rules):
    """4 quads (the Blueprint's 4 press slots) for each box of each drawn reaction."""
    return sum(4 * len(boxes(rule['effect'])) for _, rule in sprite_rules(rules))
UNDRAWN = {'flee', 'investigate', 'pulse', 'toggle'}
# Colour modes (a rule's nativeHue): one colour, a rainbow across the keyboard, a new colour each press, or colours that change over time.
HUES = {'rainbow': 1, 'random': 2, 'cycle': 3}  # handled by the Blueprint, never drawn by the layer


def sprite_rules(rules):
    """(rule index, rule) for every rule the layer draws. The index names the rule's R<i>_H<slot>_* parameters."""
    return [(i, rule) for i, rule in enumerate(rules) if rule['effect'] not in UNDRAWN]


def sprite_ready(rules):
    """True when every drawn rule has a quad shape (flash and lightning cover the whole layer, launch is a rocket)."""
    return all(rule['effect'] in SPRITE_EFFECTS for _, rule in sprite_rules(rules))


def key_vertex(rules, layer, literal, part):
    """Vertex code for one of the quad outputs: 'offset' (World Position Offset), 'data' (p, strength) or 'delta'
    (the pixel's offset from the press, which interpolates exactly across the quad). 'data' carries the press's colour
    too, for the colour modes: strength + 8 x (1 + hue step of 64), or the strength alone for the rule's own colour.

    Layer settings from the editor: keyCap (the most effects shown at once, all kinds together: older ones dim away as
    newer ones come) and keyCalm (fast typing plays calmer: each press that follows quickly on the one before is
    shorter, dimmer and smaller, a press next to the one just before merges into it, and a newer press of the same
    effect makes the older one fade out quickly). Every input only grows as presses come, so nothing pops back."""
    w = literal(layer.get('width', 1920)); h = literal(layer.get('height', 550))
    cap = max(0, min(64, int(layer.get('keyCap', 0) or 0))); calm = bool(layer.get('keyCalm'))
    drawn = sprite_rules(rules)
    code = 'int q=int(Index.x+.5);int r=0,part=0,slot=0;float T=-1000.0,X=960.0,Y=275.0,S=0.0,D=1.0,K=4.0;float4 A=-1000.0,AX=960.0,AY=275.0;float SC=1.0,HM=0.0;\n'
    base = 0
    for n, (i, rule) in enumerate(drawn):
        count = 4 * len(boxes(rule['effect']))
        code += ('if' if n == 0 else 'else if') + '(q<%d){r=%d;part=(q-%d)/4;slot=q-%d-part*4;}\n' % (base + count, n, base, base)
        base += count
    four = lambda i, f: 'float4(R%d_H0_%s,R%d_H1_%s,R%d_H2_%s,R%d_H3_%s)' % (i, f, i, f, i, f, i, f)
    for n, (i, rule) in enumerate(drawn):
        pick = lambda f: '(slot==0?R%d_H0_%s:slot==1?R%d_H1_%s:slot==2?R%d_H2_%s:R%d_H3_%s)' % (i, f, i, f, i, f, i, f)
        keep = max(1, min(4, int(rule.get('nativeKeep', 4))))
        size = max(0.4, min(2.5, float(rule.get('nativeSize', 1) or 1)))
        code += ('if' if n == 0 else 'else if') + '(r==%d){D=%s;T=%s;X=%s;Y=%s;S=%s;K=%d.0;A=%s;AX=%s;AY=%s;SC=%s;HM=%d.0;}\n' % (
            n, literal(rule.get('duration', 1.4)), pick('Time'), pick('X'), pick('Y'), pick('Strength'), keep, four(i, 'Time'), four(i, 'X'), four(i, 'Y'), literal(size), HUES.get(rule.get('nativeHue'), 0))
    # Only the newest K presses of each effect show (K is the editor's 'presses shown at once').
    code += 'float4 ONE=float4(1.0,1.0,1.0,1.0);bool on=Time-T>=0.0&&dot(step(T+.0001,A),ONE)<K;float sz=SC;\n'
    if calm:
        # The presses of this effect just before and just after this one (and the one before that, for merging).
        code += ('float pT=-1000.0,pX=X,pY=Y,ppT=-1000.0,ppX=X,ppY=Y,nT=100000.0,nX=X,nY=Y;\n'
                 '[unroll] for(int k=0;k<4;k++){float tk=A[k];if(tk<T-.0001&&tk>pT){ppT=pT;ppX=pX;ppY=pY;pT=tk;pX=AX[k];pY=AY[k];}else if(tk<T-.0001&&tk>ppT){ppT=tk;ppX=AX[k];ppY=AY[k];}if(tk>T+.0001&&tk<nT){nT=tk;nX=AX[k];nY=AY[k];}}\n'
                 'float gap=T-pT;float calm=smoothstep(.1,.4,gap);\n'
                 # A press next to the one just before (still playing, not itself merged) joins it instead of starting another.
                 'bool prevMerged=pT-ppT<.3&&length(float2(pX-ppX,pY-ppY))<100.0;\n'
                 'bool merged=gap<.3&&gap<D&&!prevMerged&&length(float2(X-pX,Y-pY))<100.0;\n'
                 # The next press of this effect makes this one fade out within a quarter second, unless it merged in.
                 'bool nextMerged=nT-T<.3&&length(float2(nX-X,nY-Y))<100.0&&!merged;\n'
                 'float fadeBy=nT<99999.0&&!nextMerged?saturate(1.0-(Time-nT)/.25):1.0;\n'
                 'sz*=lerp(.65,1.0,calm);S*=lerp(.5,1.0,calm)*fadeBy;D*=lerp(.55,1.0,calm);on=on&&!merged&&fadeBy>0.0;\n')
    if cap:
        # All kinds together: count the effects that started after this one; past the cap, older ones dim away.
        code += 'float G=0.0;\n'
        for j, (i, rule) in enumerate(drawn):
            code += 'G+=dot(step(T+.0001,%s),ONE)+(r>%d?dot(step(abs(%s-T),.0001),ONE):0.0);\n' % (four(i, 'Time'), j, four(i, 'Time'))
        code += 'float capW=saturate((%d.0-G)/3.0);S*=capW;on=on&&capW>0.0;\n' % cap
    code += 'float age=Time-T;on=on&&age<D;float p=saturate(age/D);float2 lo=float2(-1.0,-1.0),hi=float2(1.0,1.0);\n'
    for n, (i, rule) in enumerate(drawn):
        for k, b in enumerate(boxes(rule['effect'])):
            code += 'if(r==%d&&part==%d){lo=float2(%s,%s);hi=float2(%s,%s);}\n' % (n, k, b[0], b[1], b[2], b[3])
    code += 'float2 corner=on?lerp(lo,hi,SpriteUV)*sz:float2(0.0,0.0);\n'
    if part == 'offset':
        return code + 'float2 target=on?(float2(X,Y)+corner)/float2(' + w + ',' + h + '):float2(-4.0,-4.0);return float3((target-(AB+SpriteUV-.5))*100.0,0.0);'
    if part == 'data':
        return code + 'float hue=HM==1.0?X/1920.0*.85:HM==2.0?frac(sin(T*91.73)*437.58):HM==3.0?frac(T*.12):-1.0;return float2(p,min(S,7.9)+(hue<0.0?0.0:8.0*(1.0+floor(hue*63.0+.5))));'
    return code + 'return corner/sz;'


def pressure_probe():
    """Pixel code for the press depth probe (a test skin). The keyboard's last reported key depth (MPC Pressure, 0-1)
    is a bar along the top that falls back to nothing within half a second of the last key event, so a bar that stays
    up means events keep coming; a thin white mark stays at the last depth reported. A tick every 10%. A lamp at the
    right lights for 60 ms on each key event (held on while events stream), a strip along the bottom shows the time
    since the last event (full = just now, empty = a second or more), and a dot grows at the key with the depth."""
    return ('float2 kp=uv*float2(1920.0,550.0);float kage=Time-KLastPress;float depth=saturate(KPressure);float live=kage>=0.0?saturate(1.0-kage/.5):0.0;\n'
            'float bar=step(kp.y,70.0)*step(kp.x,depth*live*1920.0);\n'
            'float mark=step(kp.y,80.0)*step(abs(kp.x-depth*1920.0),3.0);\n'
            'float tick=step(kp.y,95.0)*step(abs(frac(kp.x/192.0+.5)-.5)*192.0,2.5);\n'
            'float lamp=(kage>=0.0&&kage<.06?1.0:0.0)*step(1800.0,kp.x)*step(130.0,kp.y)*step(kp.y,250.0);\n'
            'float since=step(510.0,kp.y)*step(kp.x,(kage>=0.0?saturate(1.0-kage):0.0)*1920.0);\n'
            'float dot=kage>=0.0&&kage<.6?saturate(1.0-length(kp-float2(KPressX,KPressY))/(30.0+depth*90.0))*(1.0-kage/.6):0.0;\n'
            'float3 barColour=lerp(float3(.1,.9,.3),float3(1.0,.15,.1),depth);\n'
            'c+=barColour*bar+float3(1.0,1.0,1.0)*mark+float3(.5,.5,.5)*tick+float3(1.0,.85,.2)*lamp+float3(.2,.5,1.0)*since+barColour*dot;a=saturate(a+bar+mark+tick+lamp+since+dot);\n')

# ---------- Koi (Aquarium template): an original top-down koi drawn by the layer's own shader ----------
KOI_PATTERNS = ['kohaku', 'sanke', 'showa', 'ogon', 'tancho', 'asagi', 'chagoi', 'shusui']


def _noise(name, at):
    """HLSL for smooth value noise (0-1) at the float2 expression 'at', into float 'name'."""
    h = lambda o: 'frac(sin(dot(%s_i+float2(%s),float2(127.1,311.7)))*43758.5453)' % (name, o)
    return ('float2 %s_p=%s;float2 %s_i=floor(%s_p);float2 %s_f=frac(%s_p);%s_f=%s_f*%s_f*(3.0-2.0*%s_f);'
            'float %s=lerp(lerp(%s,%s,%s_f.x),lerp(%s,%s,%s_f.x),%s_f.y);\n') % (
        name, at, name, name, name, name, name, name, name, name, name, h('0.0,0.0'), h('1.0,0.0'), name, h('0.0,1.0'), h('1.0,1.0'), name, name)


def koi_code(layer, seed, literal):
    """A koi seen from above, head to the right of its quad (the fish Blueprint turns it the way it swims): a body that
    bends in a travelling wave stronger toward the tail, a two-lobed tail fin that trails the body, paddling pectoral
    fins, a dorsal ridge, eyes, scale shading and a pattern (layer koiPattern). koiDepth (0 near the surface to 1 deep)
    softens the edges, dims and cools the colours and slows the beat, so deeper fish read as further away."""
    depth = max(0.0, min(1.0, float(layer.get('koiDepth', 0) or 0)))
    pattern = layer.get('koiPattern') if layer.get('koiPattern') in KOI_PATTERNS else 'kohaku'
    long_fins = bool(layer.get('koiLongFins'))
    code = ('float phase=%s*.0731;float beat=t*%s+phase;float e=%s;\n' % (seed, literal(4.6 - depth * 1.4), literal(.006 + depth * .03)))
    # The spine: a travelling wave, still at the head, strongest at the tail, plus a slow turn of the whole body.
    code += 'float env=pow(saturate((.95-uv.x)/.9),1.5);float bend=sin(uv.x*5.2-beat)*.075*env+sin(beat*.23+phase)*.035*env;float y=uv.y-.5-bend;\n'
    # Body half-width along its length: a tapered peduncle, the widest point at two thirds, a rounded nose.
    code += ('float hw=uv.x<.62?lerp(.04,.215,smoothstep(.27,.62,uv.x)):.215*sqrt(saturate(1.0-pow((uv.x-.62)/.33,2.0)));\n'
             'float body=(1.0-smoothstep(hw-e,hw+e,abs(y)))*smoothstep(.27-e,.29+e,uv.x);\n')
    # Tail fin: a fan behind the peduncle that lags the body, with a notch between its two lobes.
    tail_len = .30 if long_fins else .25
    code += ('float tx=saturate((.30-uv.x)/%s);float ty=y-sin(uv.x*5.2-beat-.9)*.05*tx;float tw=.035+tx*%s;\n'
             'float notch=smoothstep(.55,1.0,tx)*(1.0-smoothstep(.0,.07,abs(ty)))*.9;\n'
             'float tail=(1.0-smoothstep(tw-e*1.5,tw+e*1.5,abs(ty)))*step(.0001,tx)*(1.0-smoothstep(.96,1.0,tx))*(1.0-notch);\n') % (
        literal(tail_len), literal(.24 if long_fins else .16))
    # Pectoral fins: two paddles behind the head that row slowly; long-finned koi trail theirs.
    fin = .10 if long_fins else .065
    code += ('float row=sin(beat*.55+phase)*.35;float finS=0.0;[unroll] for(int s=-1;s<=1;s+=2){float2 fp=float2(uv.x-.70,(uv.y-.5-bend*.4)*s-.205);'
             'float ca=cos(.55+row),sa=sin(.55+row);float2 fr=float2(fp.x*ca-fp.y*sa,fp.x*sa+fp.y*ca);'
             'finS=max(finS,1.0-smoothstep(.85,1.0+e*8.0,length(fr/float2(%s,.042))));}\n') % literal(fin)
    # Patterns from smooth noise, fixed to the fish (so they bend with it).
    code += _noise('n1', 'float2(uv.x*7.0,y*16.0)+phase*3.1') + _noise('n2', 'float2(uv.x*15.0,y*30.0)+phase*7.7')
    code += 'float3 cBody=c;float3 cMark=c2;float head=1.0-smoothstep(.0,.06,length(float2(uv.x-.86,y*1.4))-.05);\n'
    marks = {
        'kohaku': 'cBody=lerp(cBody,cMark,smoothstep(.52,.58,n1)*step(.36,uv.x));',
        'sanke': 'cBody=lerp(cBody,cMark,smoothstep(.55,.61,n1)*step(.36,uv.x));cBody=lerp(cBody,float3(.02,.02,.025),smoothstep(.80,.84,n2)*step(.40,uv.x));',
        'showa': 'cBody=float3(.025,.025,.03);cBody=lerp(cBody,cMark,smoothstep(.55,.6,n1));cBody=lerp(cBody,c,smoothstep(.66,.7,n2)*step(.5,uv.x));',
        'ogon': 'cBody=c*(.85+.35*smoothstep(.3,.8,n2));',
        'tancho': 'cBody=lerp(cBody,cMark,head);',
        'asagi': 'cBody=lerp(cBody,cMark,smoothstep(.45,.95,abs(y)/max(hw,.001))*.9);',
        'chagoi': 'cBody=c*(.9+.2*n1);',
        'shusui': 'cBody=lerp(cBody,cMark,smoothstep(.5,.9,abs(y)/max(hw,.001)));cBody=lerp(cBody,float3(.05,.08,.12),(1.0-smoothstep(.0,.02,abs(y)))*step(.35,uv.x)*step(uv.x,.85));',
    }
    code += marks[pattern] + '\n'
    # Scales: a soft net, stronger on the metallic and scaled kinds; a lit spine and darker flanks.
    scale = '.16' if pattern in ['asagi', 'chagoi', 'ogon'] else '.07'
    code += ('float2 sc=float2(uv.x*46.0,y*46.0+frac(uv.x*23.0)*.5);float net=pow(abs(sin(sc.x*3.14159)*sin(sc.y*3.14159)),.35);'
             'float shade=1.0-.42*pow(saturate(abs(y)/max(hw,.001)),2.2);float ridge=.12*(1.0-smoothstep(.0,.03,abs(y)))*step(.42,uv.x)*step(uv.x,.78);\n'
             'cBody=cBody*shade*(1.0-%s*(1.0-net))+ridge;\n') % scale
    # Shimmer of light through the water on the back of fish near the surface.
    code += 'cBody+=(1.0-%s)*.10*pow(saturate(sin((uv.x+t*.07)*31.0+sin(y*40.0+t*.9)*1.4)*.5+.5),6.0);\n' % literal(depth)
    # Eyes, set into the sides of the head.
    code += 'float eyes=0.0;[unroll] for(int s2=-1;s2<=1;s2+=2){eyes=max(eyes,1.0-smoothstep(.6,1.0,length(float2(uv.x-.885,y-s2*.078)/float2(.016,.022))));}cBody=lerp(cBody,float3(.03,.03,.04),eyes);\n'
    # Fins and tail: translucent, a lighter shade of the body with fine rays.
    code += ('float rays=.75+.25*sin(atan2(ty,max(.001,.30-uv.x))*40.0);float3 cFin=lerp(c,c2,.25)*.85*rays;\n'
             'float finA=max(tail*.62,finS*.55)*(1.0-body);\n'
             'c=lerp(cFin,cBody,body);a=saturate(body+finA);\n')
    # Depth: dimmer, bluer and softer the deeper the fish swims.
    code += 'c*=lerp(1.0,.42,%s);c=lerp(c,c*float3(.55,.78,.95),%s);a*=lerp(1.0,.82,%s);\n' % (literal(depth), literal(depth * .7), literal(depth))
    return code


def koi_cues(rules):
    """What a koi picture is doing, from its layer's cue rules (pulse rules marked koiCue, which change nothing on their
    own but leave their press time and key in the layer's parameters): koiSpook and koiSpookAge after a spook key near
    the fish, koiFeed (0 to 1) while a key is held right by it. Where the fish is comes from the screen-space change of
    its own picture, so the whole fish agrees. Returns the code and the rule indices it reads."""
    index = {}
    for n, rule in enumerate(rules):
        if rule.get('effect') == 'pulse' and rule.get('koiCue') in ('spook', 'feed', 'letGo'): index.setdefault(rule['koiCue'], n)
    code = ('float koiSpook=0.0,koiSpookAge=1000.0,koiFeed=0.0,koiHold=0.0;'
            'float2 koiDx=ddx(UV),koiDy=ddy(UV),koiWx=ddx(World.xy),koiWy=ddy(World.xy),koiOff=UV-.5;float koiDet=koiDx.x*koiDy.y-koiDy.x*koiDx.y;'
            'float2 koiC=abs(koiDet)>1e-9?float2(koiDy.y*koiOff.x-koiDy.x*koiOff.y,-koiDx.y*koiOff.x+koiDx.x*koiOff.y)/koiDet:float2(0.0,0.0);'
            'float2 koiAt=World.xy-(koiC.x*koiWx+koiC.y*koiWy);\n')
    if 'spook' in index:
        p = 'R%d_' % index['spook']
        code += ('{float age=Time-%sTime;float near=1.0-smoothstep(560.0,720.0,length(koiAt-float2(%sX-960.0,%sY-275.0)));'
                 'if(age>=0.0&&age<1.6&&near>0.0){koiSpook=near;koiSpookAge=age;}}\n') % (p, p, p)
    if 'feed' in index and 'letGo' in index:
        d, u = 'R%d_' % index['feed'], 'R%d_' % index['letGo']
        code += ('{bool held=%sTime>%sTime;float hold=held?Time-%sTime:%sTime-%sTime;float gone=held?1.0:1.0-saturate((Time-%sTime)/.7);'
                 'float near=1.0-smoothstep(220.0,340.0,length(koiAt-float2(%sX-960.0,%sY-275.0)));koiHold=hold;koiFeed=smoothstep(.6,1.5,hold)*(1.0-smoothstep(8.0,8.8,hold))*gone*near;}\n') % (
            d, u, d, u, d, u, d, d)
    return code, sorted(index.values())


# Which way KoiTurn (signed as the actor's yaw) bends the picture so the fish curves into its turn (checked in the
# simulator 2026-12-17 with the bend made five times stronger: +1 curves the body into the turn).
KOI_TURN_SIGN = 1


def koi_image(layer, seed, literal):
    """Swimming for a top-down koi picture (head to the right, as the Aquarium's sprites are drawn). The body bends in a
    travelling wave that is still at the head and strongest at the tail, in bursts of beats and glides like a real koi;
    the tail fin trails the body and the pectoral and pelvic fins paddle about their roots. Steering (up, down, left,
    right) is the layer's roam turning the whole picture. Spooked (koiSpook), the fish snaps into a C, tucks its fins and
    beats hard; feeding (koiFeed), it hovers with fluttering fins, sways and dips its head to nibble, sucking in specks.
    koiDepth (0 near the surface to 1 deep) makes it softer, dimmer and cooler. koi_cues sets the koi* values first."""
    depth = max(0.0, min(1.0, float(layer.get('koiDepth', 0) or 0)))
    side = 1 if int(float(layer.get("seed", 1729) or 0)) % 2 else -1
    # The beat's phase and width come from the fish's Blueprint (LayerBlueprintBuilder.cpp: KoiBeat, KoiAmp, KoiTurn), so it
    # beats faster the faster it swims, lazily at a glide and while turning, each fish to its own rhythm.
    # Rising and sinking (koiRise, koiRiseRate, koiRisePhase), worked out from the time as its Blueprint does for its scale.
    shift = '%s*sin(Time*%s+%s)' % (literal(float(layer.get('koiRise', 0) or 0)), literal(float(layer.get('koiRiseRate', .12) or .12)), literal(float(layer.get('koiRisePhase', 0) or 0)))
    code = ('float phase=%s*.0731;float sp=koiSpook*exp(-koiSpookAge*1.7);float cBend=koiSpook*smoothstep(0.0,.06,koiSpookAge)*(1.0-smoothstep(.14,.4,koiSpookAge));\n'
            'float beat=KoiBeat+koiSpook*12.566*(1.0-exp(-koiSpookAge*3.2));\n'
            'float kd=%s;float gAge=Time-KoiGulp;float gA=saturate(gAge/.45)*(1.0-saturate((gAge-1.8)/.6));'
            'float amp=lerp(KoiAmp,1.8,sp)*(1.0-.65*koiFeed)*(1.0-.5*gA);float2 photoUV=uv;\n') % (seed,
        ('saturate(%s+%s*(1.0-saturate(KoiSurface)))*(1.0-saturate(KoiSurface))' % (literal(depth), shift)) if layer.get('koiFeeder') else 'saturate(%s+%s)' % (literal(depth), shift))
    if layer.get('koiFeeder'):
        # Surfacing under the finger: the view closes in on the head (drawn at the middle of the picture, where the key
        # is), the body shortens behind it as the fish tips up toward the viewer, and the tail sinks into darker water.
        code += ('koiFeed*=saturate(KoiSurface*2.0);float rise=smoothstep(0.0,1.0,koiFeed);float zoomY=1.0/(1.0+.25*rise);float zoomX=zoomY*(1.0+.35*rise);'
                 'photoUV=float2(.9,.5)+(uv-float2(.9,.5))*float2(zoomX,zoomY);float2 swimUV=photoUV;\n')
    else:
        code += 'float rise=0.0;float2 swimUV=uv;\n'
    # The body wave runs from head to tail (the picture's head is at the right, so the phase grows with uv.x), growing toward
    # the tail; the head swings a little the other way. The tail fin lags the body, and the body bends into a turn.
    code += ('float env=pow(saturate((.9-uv.x)/.9),1.5);float recoil=smoothstep(.72,1.0,uv.x);\n'
             'photoUV.y-=(sin(uv.x*6.3+beat)*.05*amp*env-sin(5.67+beat)*.008*amp*recoil+sin(beat*.25+phase)*.02*(1.0-sp)*env)*(1.0-.75*rise);\n'
             'photoUV.y-=%s*cBend*.55*(pow(uv.x-.55,2.0)-.04);photoUV.y-=%s*KoiTurn*.45*(1.0-sp)*(1.0-rise)*(pow(uv.x-.55,2.0)-.04);\n'
             'float tailW=saturate((.24-uv.x)/.24);photoUV.y-=(sin(uv.x*6.3+beat-.9*tailW)*.04*amp*(1.0-rise)+koiFeed*.035*sin(t*7.0+phase))*tailW*tailW;\n'
             'float headW=smoothstep(.62,1.0,swimUV.x);photoUV.x-=koiFeed*(1.0-rise)*(swimUV.x-.62)*.16*(.5+.5*sin(t*6.3+phase))*step(.62,swimUV.x);'
             'photoUV+=koiFeed*float2(.006*sin(t*3.3+phase),.02*sin(t*2.7+phase))*headW;\n') % (literal(side), literal(KOI_TURN_SIGN))
    # Fins paddle about their roots, the pair out of step; spooked they tuck back, feeding they flutter to hover.
    fins = [('.705', '.36', '.72', '.18', '.11', '.17', '.26', 1), ('.705', '.64', '.72', '.82', '.11', '.17', '.26', -1),
            ('.47', '.39', '.48', '.26', '.07', '.09', '.18', 1), ('.47', '.61', '.48', '.74', '.07', '.09', '.18', -1)]
    for n, (rx, ry, cx, cy, ex, ey, amount, sign) in enumerate(fins):
        code += ('{float w=saturate(1.0-length((uv-float2(%s,%s))/float2(%s,%s)));float an=(sin(beat*.5+phase+%s)*%s*(1.0-sp)*(1.15-.35*saturate(KoiAmp))+%s*sp*.55+koiFeed*.3*sin(t*9.0+%s)+KoiTurn*.12)*w*(1.0-.8*rise);'
                 'float2 d=photoUV-float2(%s,%s);photoUV=float2(%s,%s)+float2(d.x*cos(an)+d.y*sin(an),-d.x*sin(an)+d.y*cos(an));}\n') % (
            cx, cy, ex, ey, literal(n * 1.7), amount, literal(-sign), literal(n * 2.3), rx, ry, rx, ry)
    inside = 'step(0.0,photoUV.x)*step(photoUV.x,1.0)*step(0.0,photoUV.y)*step(photoUV.y,1.0)'
    if depth > .25:
        # Softer the deeper: a small cross of samples, wider with depth.
        code += ('float2 bl=float2(.004,.008)*kd;float4 photo=(Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV))*2.0'
                 '+Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV+float2(bl.x,0.0)))+Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV-float2(bl.x,0.0)))'
                 '+Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV+float2(0.0,bl.y)))+Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV-float2(0.0,bl.y))))/6.0;\n')
    else:
        code += 'float4 photo=Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(photoUV));\n'
    code += 'c=photo.rgb;a=photo.a*%s;\n' % inside
    if depth < .2 or layer.get('koiFeeder'):
        # Near the surface the fish casts a soft shadow on the pond floor below it.
        code += ('[branch] if(kd<.2){float2 su=photoUV+float2(-.03,-.09);float sh=Texture2DSample(PhotoSurface,PhotoSurfaceSampler,saturate(su)).a*step(0.0,su.x)*step(su.x,1.0)*step(0.0,su.y)*step(su.y,1.0);'
                 'float na=a+sh*.32*saturate((.2-kd)*5.0)*(1.0-a);c=c*a/max(na,1e-4);a=na;}\n')
    if layer.get('koiFeeder'):
        # A feeder opens its mouth as it feeds: a round dark opening at the snout, pulsing as it gulps.
        # It also gulps at the surface now and then on its own (KoiGulp, from its Blueprint): the same mouth, two or three times.
        code += ('[branch] if(koiFeed>0.0||gA>0.0){float mo=max(rise,gA);float gulp=mo*(.35+.65*smoothstep(-.3,.8,sin(koiFeed>0.0?t*5.0+phase:gAge*7.0-1.2)));float2 m=(photoUV-float2(.94,.5))/float2(.032,.11);float rr=length(m);'
                 'float open=1.0-smoothstep(gulp*.85,gulp*.85+.22,rr);float lip=exp(-(rr-gulp*.98)*(rr-gulp*.98)/.025)*gulp;'
                 'c*=1.0-rise*.25*saturate((.8-photoUV.x)/.6);'
                 'c=lerp(c,float3(.12,.03,.04),open*.92);c+=float3(.32,.2,.18)*lip;a=max(a,open*.95);'
                 # Water drawn in: rings closing on the mouth, at the middle of the picture where the key is.
                 'float2 q=(uv-float2(.955,.5))*float2(2.0,1.0);float d=length(q);float suck=0.0;[unroll] for(int k=0;k<3;k++){float rk=frac(-t*.9+k*.333)*.42;suck+=exp(-(d-rk)*(d-rk)/.0006)*smoothstep(.0,.08,rk)*(1.0-rk/.42);}'
                 'c+=float3(.55,.7,.72)*suck*.35*mo;a=max(a,suck*.35*mo);}\n')
    # Feeding: specks drawn in at the mouth.
    code += ('[branch] if(koiFeed>0.0){float specks=0.0;[unroll] for(int s=0;s<4;s++){float life=frac(t*1.3+s*.25+phase);'
             'float2 at=float2(1.0-life*.045,.5+sin(s*2.4+phase)*.05*(1.0-life));specks+=exp(-dot((uv-at)*float2(1.0,.5),(uv-at)*float2(1.0,.5))/.00002)*sin(life*3.1416);}'
             'specks*=1.0-rise;c=lerp(c,float3(.85,.9,.85),saturate(specks)*koiFeed);a=max(a,saturate(specks)*koiFeed*.8);}\n')
    # The light through the water is drawn on the floor by the water layer below (pond_surface).
    code += 'c*=lerp(1.0,.45,kd);c=lerp(c,c*float3(.6,.8,.95),kd*.6);a*=lerp(1.0,.85,kd);\n'
    return code

def pressure_ripple(layer, literal, rgb):
    """Pixel code for the hard press layer: the newest press, read from the depth the keyboard reports with it (MPC
    Pressure, 0-1). Past the key's actuation point (keyActuation, 0-1 of the travel) by enough, the press grows into
    a big ripple with spray: deeper presses make wider, brighter rings. A light press draws nothing here (the skin's
    own small splash answers it), so a hard press shows as the small splash growing, never as two effects."""
    act = max(0.05, min(0.95, float(layer.get('keyActuation', 0.3) or 0.3)))
    lo = min(0.97, act + (1 - act) * .30); hi = min(0.99, act + (1 - act) * .75)
    duration = max(0.6, min(4.0, float(layer.get('hardDuration', 2.2) or 2.2)))
    reach = max(120.0, min(900.0, float(layer.get('hardReach', 420) or 420)))
    return ('float2 kp=uv*float2(1920.0,550.0);float kage=Time-KLastPress;float depth=saturate(KPressure);float hard=smoothstep(%s,%s,depth);\n'
            '[branch] if(hard>0.0&&kage>=0.0&&kage<%s){float p=kage/%s;float2 d=kp-float2(KPressX,KPressY);float r=length(d);float R=%s*(.65+.35*hard);float rings=0.0;\n'
            '[unroll] for(int i=0;i<3;i++){float pi=saturate(p*1.15-i*.13);float rad=pow(pi,.7)*R;float w=4.0+16.0*pi;rings+=exp(-pow((r-rad)/w,2.0))*pow(1.0-pi,1.6)*step(.001,pi)*(1.0-i*.25);}\n'
            'float spray=0.0;[unroll] for(int j=0;j<10;j++){float an=j*.628+frac(sin(KLastPress*12.9+j*7.1)*917.3)*.5;float sp=(.45+frac(sin(j*91.7+KLastPress)*43.7)*.55)*R*.55;float2 dp=float2(cos(an),sin(an))*sp*pow(saturate(p*2.2),.6);spray+=exp(-dot(d-dp,d-dp)/(30.0+80.0*p))*(1.0-saturate(p*2.2));}\n'
            'float foam=exp(-r*r/(900.0+5000.0*p))*pow(1.0-saturate(p*3.0),2.0);float v=(rings*.85+spray*.9+foam)*hard;c+=%s*v;a=saturate(a+v);}\n') % (
        literal(lo), literal(hi), literal(duration), literal(duration), literal(reach), rgb(layer.get('hardColor', '#cfe8ec')))


def wide_calm(index, history):
    """HLSL that sets calmW for flash and lightning on a calm layer: 1 for a press that comes after a pause, down to 0
    when presses come quickly (a screen-wide flash on every fast keystroke is too much)."""
    me = 'R%d_H%d_Time' % (index, history)
    code = 'float calmW=-1000.0;'
    for other in range(4):
        if other != history:
            o = 'R%d_H%d_Time' % (index, other)
            code += 'calmW=%s<%s-.0001?max(calmW,%s):calmW;' % (o, me, o)
    return code + 'calmW=smoothstep(.2,.4,%s-calmW);' % me


def key_pixel(rules, shape, rgb):
    """Pixel code: only this quad's effect, from its press data. shape(effect) gives the effect's HLSL."""
    code = 'float p=UV.x;float band=floor(UV.y/8.0+.001);float intensity=UV.y-band*8.0;float hue=band>0.0?(band-1.0)/63.0:-1.0;float2 delta=KeyDelta;float fade=pow(1.0-p,1.6);int q=int(Index.x+.5);int r=0;c=float3(0.0,0.0,0.0);a=0.0;\n'
    base = 0
    for n, (i, rule) in enumerate(sprite_rules(rules)):
        base += 4 * len(boxes(rule['effect']))
        code += ('if' if n == 0 else 'else if') + '(q<%d)r=%d;\n' % (base, n)
    for n, (i, rule) in enumerate(sprite_rules(rules)):
        colour = rgb(rule.get('color', '#83efff'))
        if rule.get('nativeHue') in HUES:
            # A bright colour from the wheel (linear light, like the swatches).
            colour = 'pow(saturate(abs(frac(hue+float3(1.0,.6667,.3333))*6.0-3.0)-1.0),2.2)'
        code += ('[branch] if' if n == 0 else 'else if') + '(r==%d){float light=0.0;\n%sc=(%s)*light*intensity;a=saturate(light*intensity);}\n' % (n, shape(rule['effect']), colour)
    return code


# ---------- Sprites (the key effects editor's "Sprite" background effect) ----------
#
# A sprite is a picture layer (its own actor, moved by the layer Blueprint's motion and key rules like any picture) whose
# picture is a sheet of animation frames. The quad can be larger than one frame (spriteScaleX/Y >= 1) so the frame can
# turn (spriteSpin, degrees a second) and swell (spritePulse, 0 to 1, at spritePulseRate a second) without being cut off.
# spriteFrames frames in spriteCols x spriteRows play at spriteFps from a phase set by the seed, so copies differ.
# spriteTint (a colour) recolours it by spriteTintAmount (0 to 1), keeping its light and dark. A sprite with an "appear"
# cue (a pulse rule marked spriteCue, see sprite_cues) is hidden until a key is pressed, then shows for spriteShow s.

def sprite_cues(rules):
    """The rule index whose press time shows an "appear" sprite, or None."""
    for n, rule in enumerate(rules):
        if rule.get('effect') == 'pulse' and rule.get('spriteCue') == 'appear': return n
    return None


def sprite_image(layer, seed, literal, rgb, cue):
    def num(key, fallback, lo, hi):
        try: v = float(layer.get(key, fallback))
        except (TypeError, ValueError): v = fallback
        return max(lo, min(hi, v))
    cols = int(num('spriteCols', 1, 1, 16)); rows = int(num('spriteRows', 1, 1, 16))
    frames = int(num('spriteFrames', cols * rows, 1, cols * rows))
    fps = num('spriteFps', 8, 0, 30); spin = num('spriteSpin', 0, -720, 720)
    pulse = num('spritePulse', 0, 0, 1); rate = num('spritePulseRate', 1, 0.05, 6)
    sx = num('spriteScaleX', 1, 1, 4); sy = num('spriteScaleY', 1, 1, 4)
    tint = num('spriteTintAmount', 0, 0, 1)
    # Turned in the quad's own square (a spinning sprite's quad is square), then fitted to the frame's shape.
    code = 'float sprPh=frac(%s*.61803);float2 sprQ=uv-.5;\n' % seed
    if spin:
        code += 'float sprA=Time*%s+sprPh*6.2832;float sprC=cos(sprA),sprS=sin(sprA);sprQ=float2(sprC*sprQ.x+sprS*sprQ.y,-sprS*sprQ.x+sprC*sprQ.y);\n' % literal(spin * 3.14159265 / 180)
    if pulse:
        code += 'sprQ/=1.0+%s*(.5+.5*sin((Time*%s+sprPh)*6.2832));\n' % (literal(pulse * 0.45), literal(rate))
    code += 'float2 sprF=sprQ*float2(%s,%s)+.5;' % (literal(sx), literal(sy))
    code += 'float sprIn=step(0.0,sprF.x)*step(sprF.x,1.0)*step(0.0,sprF.y)*step(sprF.y,1.0);\n'
    if frames > 1 and fps > 0:
        code += 'float sprN=floor(frac(Time*%s+sprPh)*%s);\n' % (literal(fps / frames), literal(frames))
    else:
        code += 'float sprN=0.0;\n'
    # Frames keep half a pixel's worth inside their own cell so the next frame never bleeds in.
    code += ('float2 sprCell=float2(fmod(sprN,%s),floor(sprN/%s));float2 sprUV=(sprCell+clamp(sprF,.004,.996))/float2(%s,%s);\n'
             'float4 photo=Texture2DSample(PhotoSurface,PhotoSurfaceSampler,sprUV);c=photo.rgb;a=photo.a*sprIn;\n') % (
        literal(cols), literal(cols), literal(cols), literal(rows))
    if tint:
        code += 'c=lerp(c,saturate(dot(c,float3(.30,.59,.11))*2.2*%s),%s);\n' % (rgb(layer.get('spriteTint', '#ffffff')), literal(tint))
    if cue is not None:
        show = num('spriteShow', 2.5, 0.3, 20)
        code += 'float sprAge=Time-R%d_Time;a*=step(0.0,sprAge)*smoothstep(0.0,.15,sprAge)*(1.0-smoothstep(%s,%s,sprAge));\n' % (cue, literal(show), literal(show + 0.6))
    return code


# ---------- Frame rate meter (a test build from the editor's "Check fps on keyboard") ----------
# The layer's Blueprint writes the frame rate from Tick (LayerBlueprintBuilder.cpp): XcFps smoothed over about half a
# second, XcFpsLow the slowest recent frame as a rate, climbing back 3 fps a second. Levels match keyfx.js KF_FPS_LEVELS.
FPS_GOOD, FPS_OK = 27, 20


def _fps_colour(value, literal):
    return ('(%(v)s>=%(g)s?float3(.25,.95,.35):%(v)s>=%(o)s?float3(1.0,.6,.1):float3(1.0,.22,.16))'
            % {'v': value, 'g': literal(FPS_GOOD - 0.5), 'o': literal(FPS_OK - 0.5)})


def _fps_digit(value, x, y, w, h, t, blank_zero, literal):
    """Seven-segment digit of the float expression `value` (0-9) with its box's top left at x, y (layer pixels),
    w x h, strokes t thick, added into float fInk. A tens digit of 0 is left blank."""
    masks = [0 if blank_zero else 63, 6, 91, 79, 102, 109, 125, 7, 127]
    pick = ''.join('%s<%s?%s:' % ('fv', literal(i + 0.5), literal(m)) for i, m in enumerate(masks)) + '111.0'
    segs = [(w / 2, t / 2, w / 2 - t * .6, t / 2), (w - t / 2, h / 4, t / 2, h / 4 - t * .6), (w - t / 2, h * 3 / 4, t / 2, h / 4 - t * .6),
            (w / 2, h - t / 2, w / 2 - t * .6, t / 2), (t / 2, h * 3 / 4, t / 2, h / 4 - t * .6), (t / 2, h / 4, t / 2, h / 4 - t * .6), (w / 2, h / 2, w / 2 - t * .6, t / 2)]
    code = '{float fv=%s;float fm=%s;float2 fq=fp-float2(%s,%s);\n' % (value, pick, literal(x), literal(y))
    for k, (cx, cy, hx, hy) in enumerate(segs):
        code += ('fInk=max(fInk,step(.5,frac(floor(fm/%s)*.5))*saturate(1.0-max(abs(fq.x-%s)-%s,abs(fq.y-%s)-%s)));\n'
                 % (literal(2 ** k), literal(cx), literal(hx), literal(cy), literal(hy)))
    return code + '}\n'


def fps_meter(layer, literal):
    """Pixel code for the frame rate meter: a dark panel with the frame rate in big digits coloured by level (green
    27-30, orange 20-26, red under 20), the slowest recent frame in small digits to the right, and under that a
    red-orange-green scale from 10 to 31 fps with a white mark at the frame rate."""
    w, h = float(layer.get('width', 440)), float(layer.get('height', 150))
    code = ('float2 fp=uv*float2(%s,%s);float fN=clamp(floor(XcFps+.5),0.0,99.0);float fL=clamp(floor(XcFpsLow+.5),0.0,99.0);\n'
            'float2 fe=abs(fp-float2(%s,%s))-float2(%s,%s);float fPanel=saturate(1.0-(length(max(fe,0.0))-18.0));\n'
            % (literal(w), literal(h), literal(w / 2), literal(h / 2), literal(w / 2 - 18), literal(h / 2 - 18)))
    code += 'float fInk=0.0;\n' + _fps_digit('floor(fN/10.0)', 24, 20, 62, 110, 13, True, literal) + _fps_digit('fN-floor(fN/10.0)*10.0', 100, 20, 62, 110, 13, False, literal)
    code += 'float fBig=fInk;fInk=0.0;\n' + _fps_digit('floor(fL/10.0)', 262, 20, 28, 48, 7, True, literal) + _fps_digit('fL-floor(fL/10.0)*10.0', 298, 20, 28, 48, 7, False, literal)
    code += ('float fSmall=fInk;\n'
             'float fS=saturate((fp.x-200.0)/%s);float fZone=step(200.0,fp.x)*step(fp.x,%s)*step(92.0,fp.y)*step(fp.y,118.0);\n'
             'float fAt=10.0+fS*21.0;float fMark=step(abs(fp.x-(200.0+saturate((XcFps-10.0)/21.0)*%s)),3.0)*step(84.0,fp.y)*step(fp.y,126.0);\n'
             % (literal(w - 224), literal(w - 24), literal(w - 224)))
    code += ('c=float3(.02,.02,.03);c=lerp(c,%s,fBig);c=lerp(c,%s,fSmall);c=lerp(c,%s*.8,fZone);c=lerp(c,float3(1.0,1.0,1.0),fMark);\n'
             'a=max(fPanel*.9,max(fBig,max(fSmall,max(fZone,fMark))));\n') % (_fps_colour('fN', literal), _fps_colour('fL', literal), _fps_colour('fAt', literal))
    return code


# The values each large koi gives the water (LayerBlueprintBuilder.cpp, through MPC_Pond) when it gulps, with their defaults:
# the time and place of its last gulp (G, GX, GY).
POND_FIELDS = [('G', -1000), ('GX', 5000), ('GY', 5000)]


def pond_surface(layer, literal):
    """The Aquarium's water, the one full-screen layer under the fish: its gradient (color to color2, top to bottom) plus
    sunlight focused by the ripples into a faint, drifting web on the floor (two copies of the layer's caustic picture,
    kept where both are bright, in slow patches) and rings where a large koi gulped. Kept dim, so the black water still
    meets the keyboard's black. (A separate added layer over the fish, with a sky sheen and wakes fed every frame, cost the
    keyboard too much: 13 fps.)"""
    light = max(0.0, min(3.0, float(layer.get('pondLight', 1) or 0)))
    code = ('float2 W=World.xy;float T=Time;float2 cp=W/620.0;\n'
            'float k1=Texture2DSampleLevel(PhotoSurface,PhotoSurfaceSampler,frac(cp+float2(T*.013,T*.007)),0.0).r;'
            'float k2=Texture2DSampleLevel(PhotoSurface,PhotoSurfaceSampler,frac(cp*float2(1.31,1.23)+float2(.37-T*.009,.61+T*.011)),0.0).r;\n'
            'float caus=(min(k1,k2)*1.2+(k1+k2)*.05)*saturate(.55+.45*sin(W.x*.0042+W.y*.0031+T*.05));float rings=0.0;\n')
    for slot in range(int(layer.get('pondSlots', 0))):
        code += ('{{float age=T-P{n}_G;[branch] if(age>=0.0&&age<3.4){{float r=length(W-float2(P{n}_GX,P{n}_GY));float fade=1.0-age/3.4;'
                 '[unroll] for(int k=0;k<3;k++){{float rad=max(0.0,age*52.0-k*16.0);float w=3.0+age*5.0;rings+=exp(-(r-rad)*(r-rad)/(w*w))*fade*fade*step(.01,rad)*(1.0-k*.25);}}'
                 'rings+=exp(-r*r/120.0)*saturate(1.0-age/.4)*.8;}}}}\n').format(n=slot)
    code += ('c=lerp(c,c2,uv.y)+float3(.55,.86,.82)*caus*.07*%s+float3(.75,.9,.92)*saturate(rings)*.14;a=1.0;\n') % literal(light)
    return code

