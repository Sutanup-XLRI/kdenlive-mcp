// SPDX-License-Identifier: GPL-3.0-or-later
//
// How the chat looks: its colours on a dark and on a light Kdenlive, its line icons, and the few
// small controls it is made of. Everything is painted here, so it looks the same in every widget style.

#pragma once

#include <QAbstractButton>
#include <QEnterEvent>
#include <QFontMetricsF>
#include <QPainter>
#include <QPainterPath>
#include <QPalette>
#include <QScrollBar>
#include <QStyleOptionSlider>
#include <QTimer>
#include <QVariantAnimation>
#include <QWidget>

struct Look
{
    bool dark{true};
    QColor page, raised, sunken, bubble, hover, line, edge, text, soft, faint;
    QColor accent{0xD9, 0x77, 0x57};
    QColor send{0xC9, 0x64, 0x42};
    QColor good{0x5F, 0xB8, 0x6A};
    QColor bad{0xE5, 0x6B, 0x5D};

    static Look &now()
    {
        static Look look;
        return look;
    }

    // Dark or light like the Kdenlive around it, in warm greys of its own.
    static void follow(const QPalette &around)
    {
        Look &l = now();
        l.dark = around.color(QPalette::Window).lightnessF() < 0.5;
        if (l.dark) {
            l.page = QColor(0x26, 0x26, 0x24);
            l.raised = QColor(0x30, 0x30, 0x2E);
            l.sunken = QColor(0x1F, 0x1E, 0x1D);
            l.bubble = QColor(0x14, 0x14, 0x13);
            l.hover = QColor(255, 255, 255, 18);
            l.line = QColor(222, 220, 209, 28);
            l.edge = QColor(222, 220, 209, 60);
            l.text = QColor(0xF3, 0xF1, 0xEA);
            l.soft = QColor(0xC2, 0xC0, 0xB6);
            l.faint = QColor(0x9C, 0x9A, 0x92);
        } else {
            l.page = QColor(0xFA, 0xF9, 0xF5);
            l.raised = QColor(0xFF, 0xFF, 0xFF);
            l.sunken = QColor(0xF0, 0xEE, 0xE6);
            l.bubble = QColor(0xF0, 0xEE, 0xE6);
            l.hover = QColor(20, 20, 19, 14);
            l.line = QColor(31, 30, 29, 34);
            l.edge = QColor(31, 30, 29, 72);
            l.text = QColor(0x14, 0x14, 0x13);
            l.soft = QColor(0x3D, 0x3D, 0x3A);
            l.faint = QColor(0x73, 0x72, 0x6C);
        }
    }

    // For the widgets that paint themselves from a palette: texts, menus, lists.
    static QPalette palette(QPalette p)
    {
        const Look &l = now();
        for (const auto group : {QPalette::Active, QPalette::Inactive, QPalette::Disabled}) {
            p.setColor(group, QPalette::Window, l.page);
            p.setColor(group, QPalette::Base, l.raised);
            p.setColor(group, QPalette::AlternateBase, l.sunken);
            p.setColor(group, QPalette::Button, l.raised);
            p.setColor(group, QPalette::ToolTipBase, l.raised);
            const QColor ink = group == QPalette::Disabled ? l.faint : l.text;
            for (const auto role : {QPalette::WindowText, QPalette::Text, QPalette::ButtonText, QPalette::ToolTipText}) {
                p.setColor(group, role, ink);
            }
            p.setColor(group, QPalette::PlaceholderText, l.faint);
            p.setColor(group, QPalette::Link, l.accent);
            p.setColor(group, QPalette::LinkVisited, l.accent);
            p.setColor(group, QPalette::Highlight, QColor(l.accent.red(), l.accent.green(), l.accent.blue(), 110));
            p.setColor(group, QPalette::HighlightedText, l.text);
        }
        return p;
    }
};

// ---------------------------------------------------------------- icons, on a field of 20 by 20

enum class Icon {
    None,
    Plus,
    Up,
    Stop,
    Down,
    Right,
    Compose,
    Sliders,
    Tick,
    Cross,
    File,
    Picture,
    Clock,
    Dots,
    Plug,
    Scissors,
    Film,
    Eye,
    Wave,
    Pointer,
    Globe,
    Folder,
    Terminal,
    Piece,
    Pen,
    Window,
    Warning,
    Slash,
    Out,
};

static void paintIcon(QPainter &p, Icon icon, const QRectF &box, const QColor &color, qreal weight = 1.5)
{
    p.save();
    p.setRenderHint(QPainter::Antialiasing);
    p.translate(box.topLeft());
    p.scale(box.width() / 20.0, box.height() / 20.0);
    p.setPen(QPen(color, weight, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
    p.setBrush(Qt::NoBrush);
    const auto run = [&p](std::initializer_list<QPointF> points, bool closed = false) {
        QPainterPath path;
        for (const QPointF &q : points) {
            path.elementCount() ? path.lineTo(q) : path.moveTo(q);
        }
        if (closed) {
            path.closeSubpath();
        }
        p.drawPath(path);
    };
    switch (icon) {
    case Icon::None:
        break;
    case Icon::Plus:
        run({{10, 4}, {10, 16}});
        run({{4, 10}, {16, 10}});
        break;
    case Icon::Up:
        run({{10, 15.8}, {10, 4.6}});
        run({{5.2, 9.3}, {10, 4.5}, {14.8, 9.3}});
        break;
    case Icon::Stop:
        p.setPen(Qt::NoPen);
        p.setBrush(color);
        p.drawRoundedRect(QRectF(5.6, 5.6, 8.8, 8.8), 1.8, 1.8);
        break;
    case Icon::Down:
        run({{6, 8.2}, {10, 12.2}, {14, 8.2}});
        break;
    case Icon::Right:
        run({{8.2, 6}, {12.2, 10}, {8.2, 14}});
        break;
    case Icon::Compose:
        run({{10, 4.2}, {5.6, 4.2}, {4.2, 5.6}, {4.2, 14.4}, {5.6, 15.8}, {14.4, 15.8}, {15.8, 14.4}, {15.8, 10}});
        run({{14.7, 3.3}, {16.7, 5.3}, {10.6, 11.4}, {8.1, 11.9}, {8.6, 9.4}}, true);
        break;
    case Icon::Sliders:
        run({{3.4, 6.4}, {9.6, 6.4}});
        run({{14.2, 6.4}, {16.6, 6.4}});
        p.drawEllipse(QPointF(11.9, 6.4), 2.1, 2.1);
        run({{3.4, 13.6}, {5.8, 13.6}});
        run({{10.4, 13.6}, {16.6, 13.6}});
        p.drawEllipse(QPointF(8.1, 13.6), 2.1, 2.1);
        break;
    case Icon::Tick:
        run({{4.6, 10.6}, {8.3, 14.2}, {15.4, 6.2}});
        break;
    case Icon::Cross:
        run({{5.6, 5.6}, {14.4, 14.4}});
        run({{14.4, 5.6}, {5.6, 14.4}});
        break;
    case Icon::File:
        run({{5.6, 3.6}, {11.4, 3.6}, {14.8, 7}, {14.8, 16.4}, {5.6, 16.4}}, true);
        run({{11.4, 3.6}, {11.4, 7}, {14.8, 7}});
        break;
    case Icon::Picture:
        p.drawRoundedRect(QRectF(3.4, 4.4, 13.2, 11.2), 2, 2);
        p.drawEllipse(QPointF(7.2, 8.1), 1.2, 1.2);
        run({{3.8, 14}, {8.4, 10.6}, {10.8, 12.6}, {13.2, 9.8}, {16.4, 12.8}});
        break;
    case Icon::Clock:
        p.drawEllipse(QPointF(10, 10), 6.4, 6.4);
        run({{10, 6.4}, {10, 10}, {12.6, 11.6}});
        break;
    case Icon::Dots:
        p.setPen(Qt::NoPen);
        p.setBrush(color);
        for (const qreal x : {5.0, 10.0, 15.0}) {
            p.drawEllipse(QPointF(x, 10), 1.35, 1.35);
        }
        break;
    case Icon::Plug: {
        run({{7.4, 3.4}, {7.4, 6.8}});
        run({{12.6, 3.4}, {12.6, 6.8}});
        QPainterPath body(QPointF(4.8, 6.8));
        body.lineTo(15.2, 6.8);
        body.lineTo(15.2, 9);
        body.cubicTo(15.2, 12.2, 13, 13.8, 10, 13.8);
        body.cubicTo(7, 13.8, 4.8, 12.2, 4.8, 9);
        body.closeSubpath();
        p.drawPath(body);
        run({{10, 13.8}, {10, 16.8}});
        break;
    }
    case Icon::Scissors:
        p.drawEllipse(QPointF(5.9, 14.1), 2.1, 2.1);
        p.drawEllipse(QPointF(14.1, 14.1), 2.1, 2.1);
        run({{7.1, 12.4}, {13.8, 3.6}});
        run({{12.9, 12.4}, {6.2, 3.6}});
        break;
    case Icon::Film:
        p.drawRoundedRect(QRectF(3.4, 4.4, 13.2, 11.2), 1.6, 1.6);
        run({{6.6, 4.4}, {6.6, 15.6}});
        run({{13.4, 4.4}, {13.4, 15.6}});
        run({{3.4, 10}, {6.6, 10}});
        run({{13.4, 10}, {16.6, 10}});
        break;
    case Icon::Eye: {
        QPainterPath lid(QPointF(3, 10));
        lid.quadTo(QPointF(10, 2.6), QPointF(17, 10));
        lid.quadTo(QPointF(10, 17.4), QPointF(3, 10));
        p.drawPath(lid);
        p.drawEllipse(QPointF(10, 10), 2.2, 2.2);
        break;
    }
    case Icon::Wave: {
        const qreal h[] = {2, 4.4, 6.4, 3.4, 5.2, 2.2};
        for (int i = 0; i < 6; ++i) {
            const qreal x = 3.8 + i * 2.5;
            run({{x, 10 - h[i]}, {x, 10 + h[i]}});
        }
        break;
    }
    case Icon::Pointer:
        run({{5, 3.6}, {5, 15}, {8.2, 12.2}, {10.4, 16.6}, {12.4, 15.6}, {10.3, 11.4}, {14.4, 11}}, true);
        break;
    case Icon::Globe:
        p.drawEllipse(QPointF(10, 10), 6.5, 6.5);
        p.drawEllipse(QPointF(10, 10), 2.8, 6.5);
        run({{3.5, 10}, {16.5, 10}});
        break;
    case Icon::Folder:
        run({{3.4, 5.4}, {8, 5.4}, {9.6, 7.2}, {16.6, 7.2}, {16.6, 15.2}, {3.4, 15.2}}, true);
        break;
    case Icon::Terminal:
        run({{4, 6}, {8, 10}, {4, 14}});
        run({{10, 14.4}, {16, 14.4}});
        break;
    case Icon::Piece: {
        QPainterPath j(QPointF(4, 7));
        j.lineTo(7.6, 7);
        j.cubicTo(6.4, 3, 11.8, 3, 10.6, 7);
        j.lineTo(14, 7);
        j.lineTo(14, 10.2);
        j.cubicTo(18, 9, 18, 14.4, 14, 13.2);
        j.lineTo(14, 16.4);
        j.lineTo(4, 16.4);
        j.closeSubpath();
        p.drawPath(j);
        break;
    }
    case Icon::Pen:
        run({{13.4, 4}, {16, 6.6}, {7, 15.6}, {3.8, 16.2}, {4.4, 13}}, true);
        break;
    case Icon::Window:
        p.drawRoundedRect(QRectF(3.4, 4.4, 13.2, 11.2), 1.8, 1.8);
        run({{3.4, 7.8}, {16.6, 7.8}});
        break;
    case Icon::Warning:
        run({{10, 3.8}, {16.8, 15.8}, {3.2, 15.8}}, true);
        run({{10, 8.6}, {10, 11.8}});
        run({{10, 13.6}, {10, 13.7}});
        break;
    case Icon::Slash:
        run({{12, 4}, {8, 16}});
        break;
    case Icon::Out:
        run({{9, 4.6}, {4.6, 4.6}, {4.6, 15.4}, {15.4, 15.4}, {15.4, 11}});
        run({{11.6, 4}, {16, 4}, {16, 8.4}});
        run({{16, 4}, {9.8, 10.2}});
        break;
    }
    p.restore();
}

// ---------------------------------------------------------------- small controls

// An icon that is a button; round and filled for the one that sends.
class IconButton : public QAbstractButton
{
public:
    IconButton(Icon icon, const QString &tip, QWidget *parent, bool filled = false)
        : QAbstractButton(parent)
        , m_icon(icon)
        , m_filled(filled)
    {
        setToolTip(tip);
        setAccessibleName(tip);
        setCursor(Qt::PointingHandCursor);
        setFocusPolicy(Qt::TabFocus);
        setAttribute(Qt::WA_Hover);
        setFixedSize(30, 30);
    }

    void become(Icon icon, const QString &tip)
    {
        m_icon = icon;
        setToolTip(tip);
        setAccessibleName(tip);
        update();
    }

    // A small mark, such as "a connector wants you to sign in".
    void mark(const QColor &c)
    {
        m_mark = c;
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        const QRectF r = QRectF(rect()).adjusted(1, 1, -1, -1);
        p.setPen(Qt::NoPen);
        if (m_filled) {
            QColor c = isEnabled() ? (m_icon == Icon::Stop ? l.text : l.send) : l.hover;
            p.setBrush(isDown() ? c.darker(112) : underMouse() && isEnabled() ? c.lighter(108) : c);
            p.drawEllipse(r);
        } else if (underMouse() || isDown() || isChecked() || hasFocus()) {
            p.setBrush(l.hover);
            p.drawRoundedRect(r, 8, 8);
        }
        const QColor ink = m_filled ? (!isEnabled() ? l.faint : m_icon == Icon::Stop ? l.page : QColor(Qt::white)) : isEnabled() ? l.soft : l.faint;
        paintIcon(p, m_icon, QRectF(width() / 2.0 - 10, height() / 2.0 - 10, 20, 20), ink, m_filled ? 1.9 : 1.5);
        if (m_mark.isValid()) {
            p.setPen(QPen(l.raised, 1.5));
            p.setBrush(m_mark);
            p.drawEllipse(QPointF(width() - 8, 8), 3.6, 3.6);
        }
    }

private:
    Icon m_icon;
    bool m_filled;
    QColor m_mark;
};

// A scroll bar that keeps out of the way.
class Slim : public QScrollBar
{
public:
    explicit Slim(QWidget *parent)
        : QScrollBar(Qt::Vertical, parent)
    {
        setAttribute(Qt::WA_Hover);
    }
    QSize sizeHint() const override { return {10, 40}; }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        QStyleOptionSlider o;
        initStyleOption(&o);
        const QRectF at = style()->subControlRect(QStyle::CC_ScrollBar, &o, QStyle::SC_ScrollBarSlider, this);
        const double w = underMouse() || isSliderDown() ? 6 : 4;
        p.setPen(Qt::NoPen);
        p.setBrush(isSliderDown() ? Look::now().faint : Look::now().edge);
        p.drawRoundedRect(QRectF(width() - w - 2, at.top() + 2, w, qMax(8.0, at.height() - 4)), w / 2, w / 2);
    }
};

// A button that keeps its words as they are: Kdenlive adds a keyboard hint ("&") to the text of
// every button it finds.
class Words : public QAbstractButton
{
public:
    Words(const QString &text, QWidget *parent)
        : QAbstractButton(parent)
    {
        setText(text);
    }
    QString text() const { return m_words; }
    void setText(const QString &text)
    {
        m_words = text;
        setAccessibleName(text);
        updateGeometry();
        update();
    }

private:
    QString m_words;
};

// Words that are a button: quiet, outlined, or the one to press.
class Pill : public Words
{
public:
    enum Kind { Quiet, Outline, Solid };

    Pill(const QString &text, Kind kind, QWidget *parent, bool opens = false)
        : Words(text, parent)
        , m_kind(kind)
        , m_opens(opens)
    {
        setCursor(Qt::PointingHandCursor);
        setFocusPolicy(Qt::TabFocus);
        setAttribute(Qt::WA_Hover);
        setSizePolicy(QSizePolicy::Preferred, QSizePolicy::Fixed);
    }

    QSize sizeHint() const override
    {
        const int w = int(QFontMetricsF(font()).horizontalAdvance(text())) + (m_kind == Quiet ? 16 : 26) + (m_opens ? 16 : 0);
        return {w, QFontMetrics(font()).height() + 12};
    }
    QSize minimumSizeHint() const override { return {qMin(sizeHint().width(), 56), sizeHint().height()}; }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        const QRectF r = QRectF(rect()).adjusted(0.5, 0.5, -0.5, -0.5);
        const bool hot = underMouse() || hasFocus();
        QColor ink = m_kind == Quiet ? l.soft : l.text;
        if (m_kind == Solid) {
            const QColor c = l.text;
            p.setPen(Qt::NoPen);
            p.setBrush(isDown() ? c.darker(120) : hot ? c.darker(107) : c);
            p.drawRoundedRect(r, 8, 8);
            ink = l.page;
        } else {
            p.setPen(m_kind == Outline ? QPen(l.edge, 1) : QPen(Qt::NoPen));
            p.setBrush(hot || isDown() ? QBrush(l.hover) : QBrush(Qt::NoBrush));
            p.drawRoundedRect(r, 8, 8);
        }
        p.setPen(isEnabled() ? ink : l.faint);
        QRectF words = r.adjusted(m_kind == Quiet ? 8 : 12, 0, m_kind == Quiet ? -8 : -12, 0);
        if (m_opens) {
            paintIcon(p, Icon::Down, QRectF(words.right() - 13, r.center().y() - 7.5, 16, 16), l.faint);
            words.adjust(0, 0, -15, 0);
        }
        p.drawText(words, Qt::AlignVCenter | (m_opens ? Qt::AlignLeft : Qt::AlignHCenter), QFontMetricsF(font()).elidedText(text(), Qt::ElideRight, words.width() + 1));
    }

private:
    Kind m_kind;
    bool m_opens;
};

// On or off.
class Toggle : public QAbstractButton
{
public:
    explicit Toggle(QWidget *parent)
        : QAbstractButton(parent)
    {
        setCheckable(true);
        setCursor(Qt::PointingHandCursor);
        setFocusPolicy(Qt::TabFocus);
        setFixedSize(34, 20);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        const Look &l = Look::now();
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(Qt::NoPen);
        p.setBrush(isChecked() ? QColor(0x2C, 0x84, 0xDB) : l.edge);
        p.setOpacity(isEnabled() ? 1 : 0.45);
        p.drawRoundedRect(QRectF(rect()).adjusted(1, 1, -1, -1), 9, 9);
        p.setBrush(Qt::white);
        p.drawEllipse(QPointF(isChecked() ? width() - 10 : 10, height() / 2.0), 7, 7);
    }
};
