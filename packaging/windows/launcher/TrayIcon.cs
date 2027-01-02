// The tray icon: the app's own, in colors that show on the taskbar.

using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PiWeb
{
    static class TrayIcon
    {
        /// The app icon's bubble.
        static readonly Color Teal = Color.FromArgb(0x23, 0x45, 0x4B);

        /// The taskbar's own mode, which Settings keeps apart from the apps'.
        /// Without the value (Windows 10 before 1903) the taskbar is dark.
        public static bool TaskbarIsDark
        {
            get
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                    return !(key != null && key.GetValue("SystemUsesLightTheme") is int light && light == 1);
            }
        }

        public static Icon Draw(bool dark, bool badge)
        {
            var size = SystemInformation.SmallIconSize;
            using (var app = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            using (var small = new Icon(app, size))
            using (var bitmap = new Bitmap(size.Width, size.Height))
            {
                using (var graphics = Graphics.FromImage(bitmap))
                    graphics.DrawIcon(small, new Rectangle(Point.Empty, size));
                if (dark) SwapColors(bitmap);
                if (badge) AddDot(bitmap);
                var handle = bitmap.GetHicon();
                // An Icon from a handle does not own it: copy it, then free the handle.
                using (var owner = Icon.FromHandle(handle))
                {
                    var copy = (Icon)owner.Clone();
                    Native.DestroyIcon(handle);
                    return copy;
                }
            }
        }

        /// A white bubble with a teal π: the teal one has a contrast under 2:1
        /// with a dark taskbar. Each pixel lies between the two colors, and moves to
        /// the same distance from the other one.
        static void SwapColors(Bitmap bitmap)
        {
            for (var y = 0; y < bitmap.Height; y++)
            {
                for (var x = 0; x < bitmap.Width; x++)
                {
                    var c = bitmap.GetPixel(x, y);
                    bitmap.SetPixel(x, y, Color.FromArgb(c.A, Swap(c.R, Teal.R), Swap(c.G, Teal.G), Swap(c.B, Teal.B)));
                }
            }
        }

        static int Swap(int value, int teal)
        {
            return Math.Min(255, Math.Max(teal, teal + 255 - value));
        }

        /// A red dot in the top right corner, ringed in white so it shows on
        /// a dark taskbar and a light one.
        static void AddDot(Bitmap bitmap)
        {
            using (var graphics = Graphics.FromImage(bitmap))
            {
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var dot = bitmap.Width * 0.45f;
                var corner = new RectangleF(bitmap.Width - dot, 0, dot, dot);
                using (var ring = new SolidBrush(Color.White)) graphics.FillEllipse(ring, corner);
                corner.Inflate(-dot * 0.15f, -dot * 0.15f);
                using (var red = new SolidBrush(Color.FromArgb(0xE5, 0x39, 0x35))) graphics.FillEllipse(red, corner);
            }
        }
    }
}
