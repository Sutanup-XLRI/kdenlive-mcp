// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <QAbstractItemView>
#include <QAbstractProxyModel>
#include <QElapsedTimer>
#include <QHash>
#include <QPointer>
#include <QString>

// Kdenlive freezes for good when it saves the project while it is still reading a clip into its bin:
// the clip holds a lock until it is there, and saving waits for that lock in the same thread. Whatever
// saves, or writes a copy to read from, has to look here first.

/** Kdenlive's own list of the clips in the bin, behind whatever the bin shows of it. */
inline QAbstractItemModel *clipList(const QWidget *window)
{
    static QPointer<QAbstractItemModel> known;
    if (!known && window) {
        const auto views = window->findChildren<QAbstractItemView *>();
        for (const QAbstractItemView *v : views) {
            QAbstractItemModel *m = v->model();
            while (auto *proxy = qobject_cast<QAbstractProxyModel *>(m)) {
                m = proxy->sourceModel();
            }
            if (m && qstrcmp(m->metaObject()->className(), "ProjectItemModel") == 0) {
                known = m;
                break;
            }
        }
    }
    return known;
}

/** The name of a clip that is still being read, or nothing. */
inline QString clipBeingRead(const QAbstractItemModel *clips, const QModelIndex &folder = QModelIndex())
{
    // Kdenlive's number for a clip's status. A clip that is there can be dragged; one that is being read
    // or whose file is missing cannot, and only this tells the two apart.
    constexpr int StatusRole = Qt::UserRole + 17;
    enum { Missing = 2, Waiting = 3, Deleting = 4 };
    static QHash<QString, QElapsedTimer> unknown;
    if (!clips) {
        return QString();
    }
    for (int r = 0; r < clips->rowCount(folder); r++) {
        const QModelIndex i = clips->index(r, 0, folder);
        const Qt::ItemFlags f = clips->flags(i);
        if (f & (Qt::ItemIsDragEnabled | Qt::ItemIsDropEnabled)) {
            const QString inside = clipBeingRead(clips, i);
            if (!inside.isEmpty()) {
                return inside;
            }
            continue;
        }
        const int status = i.data(StatusRole).toInt();
        if (status == Missing) {
            continue;
        }
        const QString name = i.data().toString();
        if (status != Waiting && status != Deleting) {
            // A Kdenlive that numbers things differently. Do not wait for ever then.
            const QString id = i.data(Qt::UserRole).toString();
            if (!unknown.contains(id)) {
                unknown[id].start();
            }
            if (unknown[id].elapsed() > 15000) {
                continue;
            }
        }
        return name.isEmpty() ? QStringLiteral("a clip") : name;
    }
    return QString();
}
