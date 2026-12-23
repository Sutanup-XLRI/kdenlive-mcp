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

/**
 * Kdenlive's number for the status of a clip, 0 if it cannot be told. It is not the same in every version,
 * but it has always followed the number for what is being worked out about a clip, and that one gives
 * itself away by its type.
 */
inline int statusRole(const QModelIndex &clip)
{
    static int known = 0;
    for (int r = Qt::UserRole + 14; !known && r < Qt::UserRole + 30; r++) {
        if (QByteArray(clip.data(r).typeName()).contains("TaskManagerStatus")) {
            known = r + 1;
        }
    }
    return known;
}

/** The name of a clip that is still being read, or nothing. */
inline QString clipBeingRead(const QAbstractItemModel *clips, const QModelIndex &folder = QModelIndex())
{
    // A clip that is there can be dragged; one that is being read or whose file is missing cannot, and
    // only its status tells the two apart.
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
        const int role = statusRole(i);
        const int status = role ? i.data(role).toInt() : -1;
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
