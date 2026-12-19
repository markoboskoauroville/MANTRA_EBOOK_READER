#!/bin/sh
# build.sh: Ebook Reader (Mantra).app, swiftc straight, no Xcode. Run ONLY by the GitHub workflow (SIGN=- NO_INSTALL=1):
# nothing is compiled on the Mac. On the Mac the release app.zip is downloaded, unzipped into /Applications and signed
# "Mantra Apps". web/ (the page and foliate-js) is copied into Resources/web.
set -e
cd "$(dirname "$0")"
V=$(sed -n 's/^let VERSION = \([0-9]*\)/\1/p' app/App.swift)
NAME="Ebook Reader (Mantra)"
EXE="EbookReader"
APP="build/$NAME.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -swift-version 5 -parse-as-library -target arm64-apple-macos14.0 -o "$APP/Contents/MacOS/$EXE" app/*.swift
[ -x "$APP/Contents/MacOS/$EXE" ] || { echo "the app did not build"; exit 1; }
cp -R web "$APP/Contents/Resources/web"
doc() { # $1 name, $2 UTI list, $3 extensions
  printf '<dict><key>CFBundleTypeName</key><string>%s</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>Alternate</string>' "$1"
  printf '<key>CFBundleTypeExtensions</key><array>'; for e in $3; do printf '<string>%s</string>' "$e"; done; printf '</array>'
  printf '<key>LSItemContentTypes</key><array>'; for u in $2; do printf '<string>%s</string>' "$u"; done; printf '</array></dict>'
}
DOCS="$(doc 'EPUB book' 'org.idpf.epub-container' 'epub')$(doc 'Kindle book' 'community.auroville.ebookreader.mobi' 'mobi azw azw3 prc')$(doc 'FictionBook' 'community.auroville.ebookreader.fb2' 'fb2 fbz')$(doc 'Comic book' 'community.auroville.ebookreader.cbz' 'cbz')$(doc 'PDF book' 'com.adobe.pdf' 'pdf')$(doc 'Scanned pages (zip)' 'public.zip-archive' 'zip')$(doc 'Scanned page' 'public.jpeg public.png public.tiff public.heic' 'jpg jpeg png tif tiff heic')$(doc 'Folder of scanned pages' 'public.folder' '')"
imp() { printf '<dict><key>UTTypeIdentifier</key><string>%s</string><key>UTTypeDescription</key><string>%s</string><key>UTTypeConformsTo</key><array><string>public.data</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array>' "$1" "$2"; for e in $3; do printf '<string>%s</string>' "$e"; done; printf '</array></dict></dict>'; }
UTIS="$(imp community.auroville.ebookreader.mobi 'Kindle book' 'mobi azw azw3 prc')$(imp community.auroville.ebookreader.fb2 'FictionBook' 'fb2 fbz')$(imp community.auroville.ebookreader.cbz 'Comic book' 'cbz')"
cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$NAME</string>
<key>CFBundleDisplayName</key><string>$NAME</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleIdentifier</key><string>community.auroville.ebookreader</string>
<key>CFBundleExecutable</key><string>$EXE</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$V</string>
<key>CFBundleVersion</key><string>$V</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSApplicationCategoryType</key><string>public.app-category.books</string>
<key>UTImportedTypeDeclarations</key><array>$UTIS</array>
<key>CFBundleDocumentTypes</key><array>$DOCS</array>
</dict></plist>
PL
plutil -lint "$APP/Contents/Info.plist"
I=build/AppIcon.iconset; rm -rf $I; mkdir -p $I
for s in 16 32 128 256 512; do
  sips -z $s $s icon/icon_1024.png --out $I/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) icon/icon_1024.png --out $I/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns $I -o "$APP/Contents/Resources/AppIcon.icns"
codesign --force --deep -s "${SIGN:-Mantra Apps}" "$APP"
echo "built $APP (v$V)"
