# blender/compose_test.py
# Turns the rendered frames + voice into the final reel: word-by-word captions
# (white, black outline, like the "day in the life" style), a top title tag,
# and quiet background music under the voice.
#   python3 blender/compose_test.py <work_dir> <music.mp3>
import json, subprocess, sys, os
work, music = sys.argv[1], sys.argv[2]
words = json.load(open(os.path.join(work, 'words.json')))
font = os.path.join(work, 'font.ttf')

def esc(t):
    return t.replace('\\', '\\\\').replace("'", "’").replace(':', '\\:').replace(',', '\\,').replace('%', '\\%')

f = [f"drawbox=x=(iw-560)/2:y=150:w=560:h=78:color=black@0.85:t=fill",
     f"drawtext=fontfile='{font}':text='MOON PENGUIN WORKSHOP':fontsize=34:fontcolor=white:x=(w-tw)/2:y=150+(78-th)/2"]
for w in words:
    t = esc(w['w'].strip('.,?!'))
    f.append(f"drawtext=fontfile='{font}':text='{t}':fontsize=96:fontcolor=white:borderw=9:bordercolor=black:"
             f"x=(w-tw)/2:y=h*0.60:enable='between(t,{w['start']:.3f},{w['end']:.3f})'")
vf = ','.join(f)
out = os.path.join(work, 'penguin_test.mp4')
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-framerate', '30', '-i', os.path.join(work, 'frames', 'f_%04d.png'),
                '-i', os.path.join(work, 'voice.wav'), '-i', music,
                '-filter_complex', f"[0:v]{vf}[v];[2:a]volume=0.08[m];[1:a][m]amix=inputs=2:duration=first:normalize=0[a]",
                '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20',
                '-c:a', 'aac', '-b:a', '160k', '-shortest', out], check=True)
print(out)
