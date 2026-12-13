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
}
