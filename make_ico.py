from PIL import Image
img = Image.open('icon-512.png').convert('RGBA')
img.save('app.ico', format='ICO', sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
print('ico ok')
