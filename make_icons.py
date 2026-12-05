from PIL import Image, ImageDraw
import math

def make(size, path):
    img = Image.new('RGBA', (size, size), (0,0,0,0))
    d = ImageDraw.Draw(img)
    # 渐变底
    for y in range(size):
        t = y / (size-1)
        r = int(0x1a + (0x6d-0x1a)*t)
        g = int(0x16 + (0x2e-0x16)*t)
        b = int(0x28 + (0x63-0x28)*t)
        d.line([(0,y),(size,y)], fill=(r,g,b,255))
    # 圆角遮罩
    mask = Image.new('L', (size,size), 0)
    md = ImageDraw.Draw(mask)
    rad = int(size*0.22)
    md.rounded_rectangle([0,0,size-1,size-1], radius=rad, fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)

    cx, cy = size/2, size/2
    # 二十面骰：正三角 + 内三角
    R = size*0.30
    pts = [(cx + R*math.cos(math.radians(-90+120*i)), cy + R*math.sin(math.radians(-90+120*i))) for i in range(3)]
    d.polygon(pts, outline=(0xe8,0xdd,0xff,255), width=max(3,int(size*0.018)))
    Ri = R*0.52
    pts2 = [(cx + Ri*math.cos(math.radians(-90+120*i)), cy + Ri*math.sin(math.radians(-90+120*i))) for i in range(3)]
    d.polygon(pts2, fill=(0xb4,0x8c,0xff,255))
    # 顶点连线
    for p in pts:
        d.line([ (cx,cy), p ], fill=(0xe8,0xdd,0xff,180), width=max(2,int(size*0.008)))
    # 底部三个点（骰点）
    for i in range(3):
        x = cx + (i-1)*size*0.13
        y = cy + size*0.30
        rr = size*0.022
        d.ellipse([x-rr,y-rr,x+rr,y+rr], fill=(0xff,0xca,0x6b,255))
    img.save(path)

make(512, 'icon-512.png')
make(192, 'icon-192.png')
make(180, 'apple-touch-icon.png')
print('icons ok')
